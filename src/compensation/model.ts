import { createHash } from 'node:crypto';
import { z } from 'zod';
import { currencyOf, isCurrencyCode, toUsdPerYear } from '../currency';
import { findRows, MAX_ROWS } from '../datasets/rows';
import { cleanEmployer, employerKey } from '../employer';
import { stripHtml } from '../http';
import { safeHref } from '../web/format';
import { feedItemKey } from '../text-utils';
import type { NormalizedJob } from '../types';

/*
 * Market compensation, leveling and open-job harvesting (pure).
 *
 * Normalizes salary & leveling records (Base, RSUs/Equity, Bonus, Total Comp,
 * Level, Years of Experience, Location) from:
 * 1. Public APIs (Ratelys open API / JSON endpoints)
 * 2. Apify Actors (REST API or MCP server, e.g. parseforge/levels-fyi-scraper)
 * 3. Imported CSV / JSON datasets (Levels.fyi, Glassdoor, LinkedIn, Ratelys)
 * 4. Manual benchmark entries
 *
 * Also extracts open job postings when an external dataset or Actor run carries
 * job listings alongside compensation fields, enriching the posting description
 * with structured Base / RSU / Bonus / Level / YOE details so the normal
 * Renaski pipeline can score and track them.
 */

export const COMP_SOURCES = ['ratelys', 'levels_fyi', 'glassdoor', 'linkedin', 'apify', 'import', 'manual'] as const;
export type CompSource = (typeof COMP_SOURCES)[number];

export const APIFY_MODES = ['rest', 'mcp'] as const;
export type ApifyMode = (typeof APIFY_MODES)[number];

export const DEFAULT_APIFY_ACTOR = 'parseforge/levels-fyi-scraper';
export const DEFAULT_RATELYS_URL = 'https://api.ratelys.com/v1/compensations';

const MAX_TEXT = 300;
const MAX_URL = 2_000;
const MAX_MONEY = 100_000_000;

export const CompSyncConfigSchema = z.object({
  autoSync: z.boolean().default(false),
  ratelysEnabled: z.boolean().default(true),
  ratelysUrl: z
    .string()
    .trim()
    .max(MAX_URL)
    .default(DEFAULT_RATELYS_URL)
    .transform((v) => safeHref(v) ?? DEFAULT_RATELYS_URL),
  apifyEnabled: z.boolean().default(false),
  apifyMode: z.enum(APIFY_MODES).default('rest'),
  apifyActor: z
    .string()
    .trim()
    .min(1)
    .max(MAX_TEXT)
    .default(DEFAULT_APIFY_ACTOR)
    .transform((v) => (/^[a-z0-9._~/-]+$/i.test(v) ? v : DEFAULT_APIFY_ACTOR)),
  importJobs: z.boolean().default(true),
  maxItemsPerSync: z.number().int().min(5).max(500).default(100),
});

export type CompSyncConfig = z.infer<typeof CompSyncConfigSchema>;

export function defaultCompSyncConfig(): CompSyncConfig {
  return CompSyncConfigSchema.parse({});
}

export function parseCompSyncConfig(raw: unknown): CompSyncConfig {
  const parsed = CompSyncConfigSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : defaultCompSyncConfig();
}

/** Ready-to-copy MCP configuration snippet for Claude Desktop / Cursor / MCP clients. */
export function mcpConfigSnippet(actor: string = DEFAULT_APIFY_ACTOR): string {
  const safeActor = /^[a-z0-9._~/-]+$/i.test(actor.trim()) ? actor.trim() : DEFAULT_APIFY_ACTOR;
  return JSON.stringify(
    {
      mcpServers: {
        'levels-fyi-scraper': {
          command: 'npx',
          args: ['-y', '@apify/cli', 'actor:run', safeActor, '--pipe'],
          env: {
            APIFY_TOKEN: 'YOUR_APIFY_API_TOKEN',
          },
        },
      },
    },
    null,
    2,
  );
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null));

const nonNegativeInt = z
  .number()
  .finite()
  .nonnegative()
  .max(MAX_MONEY)
  .transform((v) => Math.round(v));

const yearsNumber = z
  .number()
  .finite()
  .nonnegative()
  .max(80)
  .nullish()
  .transform((v) => (v !== null && v !== undefined ? Math.round(v * 10) / 10 : null));

export const CompBenchmarkFieldsSchema = z.object({
  companyName: z.string().trim().min(1).max(MAX_TEXT),
  roleTitle: z.string().trim().min(1).max(MAX_TEXT),
  level: optionalText(120),
  location: optionalText(MAX_TEXT),
  yearsExperience: yearsNumber,
  yearsAtCompany: yearsNumber,
  currency: z
    .string()
    .trim()
    .default('USD')
    .refine(isCurrencyCode, { message: 'unknown currency' })
    .transform((c) => currencyOf(c)),
  baseSalary: nonNegativeInt.refine((v) => v > 0, { message: 'baseSalary must be positive' }),
  stockAnnual: nonNegativeInt.default(0),
  bonusAnnual: nonNegativeInt.default(0),
  totalComp: nonNegativeInt.optional(),
  source: z.enum(COMP_SOURCES).default('manual'),
  sourceUrl: z
    .string()
    .trim()
    .max(MAX_URL)
    .nullish()
    .transform((v) => (v ? safeHref(v) : null)),
});

export type CompBenchmarkFields = z.infer<typeof CompBenchmarkFieldsSchema>;

export interface PreparedCompBenchmark {
  employerKey: string;
  companyName: string;
  roleTitle: string;
  level: string | null;
  location: string | null;
  yearsExperience: number | null;
  yearsAtCompany: number | null;
  currency: string;
  baseSalary: number;
  stockAnnual: number;
  bonusAnnual: number;
  totalComp: number;
  totalCompUsd: number | null;
  source: CompSource;
  sourceUrl: string | null;
  dedupKey: string;
}

export function compDedupKey(input: {
  employerKey: string;
  roleTitle: string;
  level: string | null;
  location: string | null;
  currency: string;
  baseSalary: number;
  stockAnnual: number;
  bonusAnnual: number;
  source: string;
}): string {
  const raw = [
    input.employerKey,
    input.roleTitle.trim().toLowerCase(),
    (input.level ?? '').trim().toLowerCase(),
    (input.location ?? '').trim().toLowerCase(),
    input.currency.toUpperCase(),
    String(input.baseSalary),
    String(input.stockAnnual),
    String(input.bonusAnnual),
    input.source,
  ].join('|');
  return createHash('sha256').update(raw).digest('hex');
}

export function prepareCompBenchmark(
  raw: CompBenchmarkFields,
  opts: { employerKeyOverride?: string | null } = {},
): PreparedCompBenchmark | null {
  const parsed = CompBenchmarkFieldsSchema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data;
  const key = opts.employerKeyOverride?.trim() || employerKey(d.companyName);
  if (!key) return null;
  const sum = d.baseSalary + d.stockAnnual + d.bonusAnnual;
  const totalComp = d.totalComp !== undefined && d.totalComp >= d.baseSalary ? d.totalComp : sum;
  const totalCompUsd = toUsdPerYear(totalComp, d.currency, 'year');
  const item = {
    employerKey: key,
    companyName: d.companyName,
    roleTitle: d.roleTitle,
    level: d.level,
    location: d.location,
    yearsExperience: d.yearsExperience,
    yearsAtCompany: d.yearsAtCompany,
    currency: d.currency,
    baseSalary: d.baseSalary,
    stockAnnual: d.stockAnnual,
    bonusAnnual: d.bonusAnnual,
    totalComp,
    totalCompUsd,
    source: d.source,
    sourceUrl: d.sourceUrl,
  };
  return { ...item, dedupKey: compDedupKey(item) };
}

function readString(row: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const k of keys) {
    const val = row[k];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
    if (Array.isArray(val)) {
      const strs = val.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
      if (strs.length > 0) return strs.join(', ');
    }
    if (val && typeof val === 'object' && 'name' in val && typeof (val as { name: unknown }).name === 'string') {
      const nested = (val as { name: string }).name.trim();
      if (nested.length > 0) return nested;
    }
  }
  return null;
}

/**
 * Parses money strings or numbers such as 185000, "$185,000", "185k", "₪45,000".
 * Levels.fyi sometimes reports numbers in thousands when < 1000 (e.g. 185 for $185k)
 * only on legacy exports, while standard APIs return full annual integers.
 */
export function parseMoneyValue(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/,/g, '');
  if (!cleaned) return null;
  const kMatch = /^[$\u20ac\u00a3\u20aa\u00a5]?\s*(\d+(?:\.\d+)?)\s*[kK]$/.exec(cleaned);
  if (kMatch) return Math.round(Number(kMatch[1]) * 1_000);
  const numMatch = /-?\d+(?:\.\d+)?/.exec(cleaned);
  if (!numMatch) return null;
  const n = Number(numMatch[0]);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

function readMoney(row: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const k of keys) {
    if (k in row) {
      const parsed = parseMoneyValue(row[k]);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function readYears(row: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const k of keys) {
    const val = row[k];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0 && val <= 80) return Math.round(val * 10) / 10;
    if (typeof val === 'string' && val.trim()) {
      const m = /\d+(?:\.\d+)?/.exec(val.trim());
      if (m) {
        const n = Number(m[0]);
        if (Number.isFinite(n) && n >= 0 && n <= 80) return Math.round(n * 10) / 10;
      }
    }
  }
  return null;
}

export function inferCompSource(url: string | null, rawSource: string | null, fallback: CompSource): CompSource {
  const s = (rawSource ?? '').toLowerCase();
  if (s.includes('ratelys')) return 'ratelys';
  if (s.includes('level')) return 'levels_fyi';
  if (s.includes('glassdoor')) return 'glassdoor';
  if (s.includes('linkedin')) return 'linkedin';
  if (s.includes('apify')) return 'apify';
  const u = (url ?? '').toLowerCase();
  if (u.includes('ratelys.com')) return 'ratelys';
  if (u.includes('levels.fyi')) return 'levels_fyi';
  if (u.includes('glassdoor.')) return 'glassdoor';
  if (u.includes('linkedin.com')) return 'linkedin';
  return fallback;
}

const COMPANY_KEYS = ['company', 'companyName', 'company_name', 'employer', 'organization', 'org', 'firm'] as const;
const TITLE_KEYS = ['title', 'role', 'roleTitle', 'role_title', 'jobTitle', 'job_title', 'position', 'track'] as const;
const LEVEL_KEYS = ['level', 'levelName', 'level_name', 'standardLevel', 'standard_level', 'grade', 'band', 'seniority'] as const;
const LOCATION_KEYS = ['location', 'locations', 'city', 'office', 'region', 'country', 'workLocation', 'work_location'] as const;
const BASE_KEYS = ['baseSalary', 'base_salary', 'base', 'basePay', 'base_pay', 'salary', 'annualBase', ' salaryBase'] as const;
const STOCK_KEYS = ['stockGrantValue', 'stock_grant_value', 'stockAnnual', 'stock_annual', 'rsu', 'rsus', 'stock', 'equity', 'equityAnnual', 'stockGrant'] as const;
const BONUS_KEYS = ['bonus', 'bonusAnnual', 'bonus_annual', 'annualBonus', 'annual_bonus', 'cashBonus', 'targetBonus'] as const;
const TOTAL_KEYS = ['totalYearlyCompensation', 'total_yearly_compensation', 'totalComp', 'total_comp', 'tc', 'totalCompensation', 'total_compensation', 'totalPay'] as const;
const YOE_KEYS = ['yearsOfExperience', 'years_of_experience', 'yearsExperience', 'years_experience', 'yoe', 'totalExperience', 'experienceYears'] as const;
const TENURE_KEYS = ['yearsAtCompany', 'years_at_company', 'tenure', 'companyExperience', 'yearsAtFirm'] as const;
const CURRENCY_KEYS = ['currency', 'salaryCurrency', 'salary_currency', 'payCurrency', 'originalCurrency'] as const;
const URL_KEYS = ['applyUrl', 'apply_url', 'url', 'sourceUrl', 'source_url', 'link', 'jobUrl', 'job_url'] as const;
const DESCRIPTION_KEYS = ['description', 'jobDescription', 'job_description', 'summary', 'details', 'body'] as const;

function readRangeMidpoint(val: unknown): { mid: number; min: number; max: number; currency?: string } | null {
  if (!val || typeof val !== 'object') return null;
  const obj = val as Record<string, unknown>;
  const min = parseMoneyValue(obj.min);
  const max = parseMoneyValue(obj.max);
  const currency = typeof obj.currency === 'string' ? obj.currency : undefined;
  if (min !== null && max !== null && min > 0 && max > 0) {
    return { mid: Math.round((min + max) / 2), min, max, currency };
  }
  if (min !== null && min > 0) return { mid: min, min, max: min, currency };
  if (max !== null && max > 0) return { mid: max, min: max, max, currency };
  return null;
}

export interface ParsedExternalPayload {
  benchmarks: PreparedCompBenchmark[];
  jobs: Omit<NormalizedJob, 'companyId'>[];
  skipped: number;
}

/**
 * Extracts structured compensation benchmarks AND open job postings from any
 * array of objects or CSV/JSON text (Ratelys, Levels.fyi MCP, Apify Levels.fyi /
 * Glassdoor / LinkedIn actors, or user-uploaded files).
 */
export function parseExternalRecords(
  records: readonly Record<string, unknown>[],
  opts: { defaultCompany?: string | null; defaultSource?: CompSource; employerKeyOverride?: string | null } = {},
): ParsedExternalPayload {
  const fallbackSource = opts.defaultSource ?? 'import';
  const benchmarks: PreparedCompBenchmark[] = [];
  const seenDedup = new Set<string>();
  const jobs: Omit<NormalizedJob, 'companyId'>[] = [];
  const seenJobs = new Set<string>();
  let skipped = 0;

  for (const row of records) {
    const rawCompany = readString(row, COMPANY_KEYS) ?? opts.defaultCompany ?? null;
    const companyName = rawCompany ? (cleanEmployer(rawCompany) ?? rawCompany.trim()) : null;
    const roleTitle = readString(row, TITLE_KEYS);
    if (!companyName || !roleTitle) {
      skipped++;
      continue;
    }

    const level = readString(row, LEVEL_KEYS);
    const location = readString(row, LOCATION_KEYS);
    const yearsExperience = readYears(row, YOE_KEYS);
    const yearsAtCompany = readYears(row, TENURE_KEYS);
    const baseRange = readRangeMidpoint(row.baseSalaryRange);
    const totalRange = readRangeMidpoint(row.totalCompensationRange);
    const rawCurrency = readString(row, CURRENCY_KEYS) ?? baseRange?.currency ?? totalRange?.currency ?? 'USD';
    const currency = currencyOf(rawCurrency);
    const url = safeHref(readString(row, URL_KEYS));
    const source = inferCompSource(url, readString(row, ['source', 'provider', 'platform']), fallbackSource);

    const base = readMoney(row, BASE_KEYS) ?? baseRange?.mid ?? null;
    const rawStock = readMoney(row, STOCK_KEYS) ?? 0;
    const bonus = readMoney(row, BONUS_KEYS) ?? 0;
    const total = readMoney(row, TOTAL_KEYS) ?? totalRange?.mid ?? null;

    const effectiveBase =
      base !== null && base > 0 ? base : total !== null && total > 0 ? Math.max(1, total - rawStock - bonus) : null;
    const stock =
      rawStock > 0
        ? rawStock
        : total !== null && effectiveBase !== null && total > effectiveBase + bonus
          ? total - effectiveBase - bonus
          : 0;
    let extractedSomething = false;

    if (effectiveBase !== null && effectiveBase > 0) {
      const prepared = prepareCompBenchmark(
        {
          companyName,
          roleTitle,
          level,
          location,
          yearsExperience,
          yearsAtCompany,
          currency,
          baseSalary: effectiveBase,
          stockAnnual: stock,
          bonusAnnual: bonus,
          totalComp: total ?? undefined,
          source,
          sourceUrl: url,
        },
        { employerKeyOverride: opts.employerKeyOverride },
      );
      if (prepared && !seenDedup.has(prepared.dedupKey)) {
        seenDedup.add(prepared.dedupKey);
        benchmarks.push(prepared);
        extractedSomething = true;
      }
    }

    const rawDesc = readString(row, DESCRIPTION_KEYS);
    const isJobRow =
      rawDesc !== null ||
      row.isJob === true ||
      row.kind === 'job' ||
      typeof row.jobId === 'string' ||
      typeof row.applyUrl === 'string' ||
      (url !== null && effectiveBase === null);
    if (isJobRow && url) {
      const extId =
        readString(row, ['id', 'jobId', 'job_id', 'externalId', 'reqId']) ?? feedItemKey(url, roleTitle) ?? url;
      const jobKey = `${opts.employerKeyOverride ?? employerKey(companyName)}:${extId}`;
      if (!seenJobs.has(jobKey)) {
        seenJobs.add(jobKey);
        const compNotes: string[] = [];
        if (level) compNotes.push(`Level: ${level}`);
        if (effectiveBase !== null) compNotes.push(`Base Salary: ${currency} ${effectiveBase.toLocaleString('en-US')}/yr`);
        if (stock > 0) compNotes.push(`Annual Equity / RSUs: ${currency} ${stock.toLocaleString('en-US')}/yr`);
        if (bonus > 0) compNotes.push(`Annual Bonus: ${currency} ${bonus.toLocaleString('en-US')}/yr`);
        if (yearsExperience !== null) compNotes.push(`Required Experience: ${yearsExperience} yrs`);
        const baseBody = rawDesc ? stripHtml(rawDesc) : `${roleTitle} at ${companyName}${location ? ` (${location})` : ''}`;
        const description =
          compNotes.length > 0 ? `${baseBody}\n\n--- Compensation & Leveling ---\n${compNotes.join('\n')}` : baseBody;
        const postedRaw = typeof row.postedAt === 'string' ? new Date(row.postedAt) : null;
        const validPosted = postedRaw && !Number.isNaN(postedRaw.getTime()) ? postedRaw : null;
        jobs.push({
          externalId: extId,
          employer: companyName,
          title: roleTitle,
          url,
          location: location ?? 'Remote',
          description,
          ...(baseRange && {
            salary: {
              min: baseRange.min,
              max: baseRange.max,
              currency,
              period: 'year' as const,
            },
          }),
          postedAt: validPosted ?? new Date(),
          undated: validPosted === null,
        });
        extractedSomething = true;
      }
    }

    if (!extractedSomething) skipped++;
  }

  return { benchmarks, jobs, skipped };
}

const KNOWN_COMPANY_SLUGS: readonly { slug: string; canonicalName: string; aliases: readonly string[] }[] = [
  { slug: 'riskified', canonicalName: 'Riskified', aliases: ['reskify', 'riskify', 'riskfied', 'reskified'] },
  { slug: 'monday-com', canonicalName: 'Monday.com', aliases: ['monday', 'mondaycom', 'monday.com'] },
  { slug: 'check-point', canonicalName: 'Check Point', aliases: ['checkpoint', 'check point software'] },
  { slug: 'palo-alto-networks', canonicalName: 'Palo Alto Networks', aliases: ['palo alto', 'paloalto', 'panw'] },
  { slug: 'wix', canonicalName: 'Wix', aliases: ['wix.com', 'wixcom'] },
  { slug: 'appsflyer', canonicalName: 'AppsFlyer', aliases: ['apps flyer', 'appflyer'] },
  { slug: 'cyberark', canonicalName: 'CyberArk', aliases: ['cyber ark'] },
  { slug: 'sentinelone', canonicalName: 'SentinelOne', aliases: ['sentinel one', 'sentinel 1'] },
  { slug: 'mobileye', canonicalName: 'Mobileye', aliases: ['mobile eye'] },
  { slug: 'gong', canonicalName: 'Gong', aliases: ['gong.io', 'gongio'] },
  { slug: 'snyk', canonicalName: 'Snyk', aliases: ['snik'] },
  { slug: 'jfrog', canonicalName: 'JFrog', aliases: ['j frog'] },
  { slug: 'taboola', canonicalName: 'Taboola', aliases: ['tabola'] },
  { slug: 'outbrain', canonicalName: 'Outbrain', aliases: ['out brain'] },
  { slug: 'fiverr', canonicalName: 'Fiverr', aliases: ['fiver'] },
  { slug: 'lemonade', canonicalName: 'Lemonade', aliases: [] },
  { slug: 'rapyd', canonicalName: 'Rapyd', aliases: ['rapid'] },
  { slug: 'melio', canonicalName: 'Melio', aliases: ['melio payments'] },
  { slug: 'wiz', canonicalName: 'Wiz', aliases: ['wiz.io', 'wizio'] },
  { slug: 'papaya-global', canonicalName: 'Papaya Global', aliases: ['papaya'] },
  { slug: 'payoneer', canonicalName: 'Payoneer', aliases: [] },
  { slug: 'moon-active', canonicalName: 'Moon Active', aliases: ['moonactive'] },
  { slug: 'lightricks', canonicalName: 'Lightricks', aliases: ['light tricks'] },
  { slug: 'similarweb', canonicalName: 'Similarweb', aliases: ['similar web'] },
  { slug: 'walkme', canonicalName: 'WalkMe', aliases: ['walk me'] },
  { slug: 'fireblocks', canonicalName: 'Fireblocks', aliases: ['fire blocks'] },
  { slug: 'starkware', canonicalName: 'StarkWare', aliases: ['stark ware'] },
  { slug: 'armis', canonicalName: 'Armis', aliases: ['armis security'] },
  { slug: 'cato-networks', canonicalName: 'Cato Networks', aliases: ['cato'] },
  { slug: 'vast-data', canonicalName: 'VAST Data', aliases: ['vast'] },
  { slug: 'cyera', canonicalName: 'Cyera', aliases: [] },
  { slug: 'claroty', canonicalName: 'Claroty', aliases: [] },
  { slug: 'transmit-security', canonicalName: 'Transmit Security', aliases: ['transmit'] },
  { slug: 'orca-security', canonicalName: 'Orca Security', aliases: ['orca'] },
  { slug: 'aqua-security', canonicalName: 'Aqua Security', aliases: ['aqua'] },
  { slug: 'hibob', canonicalName: 'HiBob', aliases: ['hi bob', 'bob'] },
  { slug: 'deel', canonicalName: 'Deel', aliases: ['letsdeel'] },
  { slug: 'tipalti', canonicalName: 'Tipalti', aliases: [] },
  { slug: 'guesty', canonicalName: 'Guesty', aliases: [] },
  { slug: 'verbit', canonicalName: 'Verbit', aliases: [] },
  { slug: 'playtika', canonicalName: 'Playtika', aliases: [] },
  { slug: 'ironsource', canonicalName: 'ironSource', aliases: ['iron source'] },
  { slug: 'stripe', canonicalName: 'Stripe', aliases: ['strpe'] },
  { slug: 'datadog', canonicalName: 'Datadog', aliases: ['data dog'] },
  { slug: 'google', canonicalName: 'Google', aliases: ['alphabet', 'gogle'] },
  { slug: 'facebook', canonicalName: 'Meta', aliases: ['meta', 'meta platforms'] },
  { slug: 'amazon', canonicalName: 'Amazon', aliases: ['aws', 'amazon web services'] },
  { slug: 'microsoft', canonicalName: 'Microsoft', aliases: ['msft'] },
  { slug: 'apple', canonicalName: 'Apple', aliases: [] },
  { slug: 'nvidia', canonicalName: 'Nvidia', aliases: ['nvda'] },
  { slug: 'openai', canonicalName: 'OpenAI', aliases: ['open ai'] },
  { slug: 'anthropic', canonicalName: 'Anthropic', aliases: [] },
];

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      const left = prev[j - 1]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      prev[j] = Math.min(up + 1, left + 1, diag + cost);
      diag = up;
    }
  }
  return prev[b.length]!;
}

/**
 * Resolves a user-typed company name (including typos like `reskify` -> `riskified`)
 * into ranked Levels.fyi / Ratelys company slug candidates.
 */
export function resolveCompanySlugCandidates(rawName: string): { slug: string; canonicalName: string }[] {
  const cleaned = (cleanEmployer(rawName) ?? rawName).trim();
  const lower = cleaned.toLowerCase();
  const directSlug = lower.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!directSlug) return [];

  const out: { slug: string; canonicalName: string }[] = [];
  const seen = new Set<string>();
  const push = (slug: string, canonicalName: string) => {
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    out.push({ slug, canonicalName });
  };

  for (const entry of KNOWN_COMPANY_SLUGS) {
    if (
      entry.slug === directSlug ||
      entry.canonicalName.toLowerCase() === lower ||
      entry.aliases.includes(lower) ||
      entry.aliases.includes(directSlug)
    ) {
      push(entry.slug, entry.canonicalName);
    }
  }

  if (directSlug.length >= 4) {
    let best: { slug: string; canonicalName: string; dist: number } | null = null;
    for (const entry of KNOWN_COMPANY_SLUGS) {
      const candidates = [entry.slug, entry.canonicalName.toLowerCase(), ...entry.aliases];
      for (const c of candidates) {
        const dist = editDistance(directSlug, c.replace(/[^a-z0-9]+/g, '-'));
        const maxAllowed = directSlug.length >= 7 ? 2 : 1;
        if (dist <= maxAllowed && (!best || dist < best.dist)) {
          best = { slug: entry.slug, canonicalName: entry.canonicalName, dist };
        }
      }
    }
    if (best) push(best.slug, best.canonicalName);
  }

  push(directSlug, cleaned);
  return out;
}

/**
 * Parses Levels.fyi `.md` pages (`/companies/{slug}/salaries.md` and
 * `/companies/{slug}/salaries/{role}.md`) into structured `PreparedCompBenchmark[]`.
 */
export function parseLevelsMarkdown(
  markdown: string,
  opts: { defaultCompany?: string | null; sourceUrl?: string | null; employerKeyOverride?: string | null } = {},
): PreparedCompBenchmark[] {
  if (!markdown || !markdown.trim()) return [];
  const titleMatch = /^#\s+Levels\.fyi\s+[–-]\s+(.+?)\s+Salaries/m.exec(markdown);
  const rawHeading = titleMatch?.[1]?.trim() ?? '';
  const roleSuffixMatch = /^(.+?)\s+(Software Engineer|Product Manager|Data Scientist|Product Designer|Software Engineering Manager)$/i.exec(
    rawHeading,
  );
  const companyName =
    opts.defaultCompany?.trim() ||
    (roleSuffixMatch ? roleSuffixMatch[1]!.trim() : rawHeading) ||
    'Unknown';
  const pageRole = roleSuffixMatch ? roleSuffixMatch[2]!.trim() : 'Software Engineer';

  const locMatch = /\*\*Location:\*\*\s*([^\n\r]+)/i.exec(markdown);
  const location = locMatch?.[1]?.trim() || null;

  const currMatch = /\*\*Currency:\*\*\s*([A-Z]{3})/i.exec(markdown);
  const currency = currencyOf(currMatch?.[1]?.trim() ?? 'USD');

  const urlMatch = /\*\*URL:\*\*\s*(https?:\/\/[^\s\n\r]+)/i.exec(markdown);
  const sourceUrl = safeHref(opts.sourceUrl ?? urlMatch?.[1] ?? null);

  let compBase = parseMoneyValue(/-\s*Base:\s*([^\n\r]+)/i.exec(markdown)?.[1]);
  let compStock = parseMoneyValue(/-\s*Stock:\s*([^\n\r]+)/i.exec(markdown)?.[1]) ?? 0;
  let compBonus = parseMoneyValue(/-\s*Bonus:\s*([^\n\r]+)/i.exec(markdown)?.[1]) ?? 0;

  const faqMixMatch =
    /median pay mix[^\n.]*?is\s+([$\u20ac\u00a3\u20aa\u00a5]?[\d,.]+[kK]?)\s+base salary(?:,\s*([$\u20ac\u00a3\u20aa\u00a5]?[\d,.]+[kK]?)\s+in stock per year)?(?:,?\s*(?:and\s+)?([$\u20ac\u00a3\u20aa\u00a5]?[\d,.]+[kK]?)\s+bonus)?/i.exec(
      markdown,
    );
  if (faqMixMatch) {
    const b = parseMoneyValue(faqMixMatch[1]);
    if (b && b > 0) compBase = b;
    const s = parseMoneyValue(faqMixMatch[2]);
    if (s !== null) compStock = s;
    const bo = parseMoneyValue(faqMixMatch[3]);
    if (bo !== null) compBonus = bo;
  }

  const mixSum = (compBase ?? 0) + compStock + compBonus;
  const baseRatio = compBase && mixSum > 0 ? compBase / mixSum : 0.78;
  const stockRatio = compBase && mixSum > 0 ? compStock / mixSum : 0.16;

  const yoeByLevel = new Map<string, number>();
  const yoeRe =
    /###\s+How many years of experience does a [^\n]+?\s+([A-Za-z0-9_-]+)\s+have\?\s*\n+[^\n]*?typically have\s+(\d+)(?:[–-](\d+))?\s+years/gi;
  let ym: RegExpExecArray | null;
  while ((ym = yoeRe.exec(markdown)) !== null) {
    const lvl = ym[1]!.trim();
    const low = Number(ym[2]);
    const high = ym[3] ? Number(ym[3]) : low;
    yoeByLevel.set(lvl.toLowerCase(), Math.round(((low + high) / 2) * 10) / 10);
  }

  const out: PreparedCompBenchmark[] = [];
  const seen = new Set<string>();
  const pushItem = (fields: CompBenchmarkFields) => {
    const p = prepareCompBenchmark(fields, { employerKeyOverride: opts.employerKeyOverride });
    if (p && !seen.has(p.dedupKey)) {
      seen.add(p.dedupKey);
      out.push(p);
    }
  };

  // 1. Levels Breakdown table: | Level | Median Total Compensation |
  const levelsSection = /###\s+Levels Breakdown[\s\S]*?(?=\n---|\n##|$)/i.exec(markdown)?.[0] ?? '';
  if (levelsSection) {
    for (const line of levelsSection.split(/\r?\n/)) {
      const m = /^\|\s*([^|-][^|]*?)\s*\|\s*([$\u20ac\u00a3\u20aa\u00a5]?[\d,.]+[kK]?)\s*\|/.exec(line.trim());
      if (!m) continue;
      const lvl = m[1]!.trim();
      if (/^level$/i.test(lvl)) continue;
      const total = parseMoneyValue(m[2]);
      if (!total || total <= 0) continue;
      const b = Math.max(1, Math.round(total * baseRatio));
      const s = Math.max(0, Math.round(total * stockRatio));
      const bo = Math.max(0, total - b - s);
      pushItem({
        companyName,
        roleTitle: pageRole,
        level: lvl,
        location,
        yearsExperience: yoeByLevel.get(lvl.toLowerCase()) ?? null,
        yearsAtCompany: null,
        currency,
        baseSalary: b,
        stockAnnual: s,
        bonusAnnual: bo,
        totalComp: total,
        source: 'levels_fyi',
        sourceUrl,
      });
    }
  }

  // 2. Explicit Compensation Components on a role page
  if (compBase && compBase > 0 && out.length === 0) {
    pushItem({
      companyName,
      roleTitle: pageRole,
      level: 'Median',
      location,
      yearsExperience: null,
      yearsAtCompany: null,
      currency,
      baseSalary: compBase,
      stockAnnual: compStock,
      bonusAnnual: compBonus,
      totalComp: compBase + compStock + compBonus,
      source: 'levels_fyi',
      sourceUrl,
    });
  }

  // 3. Job Families table: | Rank | Job Family | Median Total Compensation |
  const familiesSection = /###\s+Job Families[\s\S]*?(?=\n---|\n##|$)/i.exec(markdown)?.[0] ?? '';
  if (familiesSection) {
    for (const line of familiesSection.split(/\r?\n/)) {
      const m = /^\|\s*\d+\s*\|\s*([^|]+?)\s*\|\s*([$\u20ac\u00a3\u20aa\u00a5]?[\d,.]+[kK]?)\s*\|/.exec(line.trim());
      if (!m) continue;
      const family = m[1]!.trim();
      const total = parseMoneyValue(m[2]);
      if (!family || !total || total <= 0) continue;
      const b = Math.max(1, Math.round(total * baseRatio));
      const s = Math.max(0, Math.round(total * stockRatio));
      const bo = Math.max(0, total - b - s);
      pushItem({
        companyName,
        roleTitle: family,
        level: null,
        location,
        yearsExperience: null,
        yearsAtCompany: null,
        currency,
        baseSalary: b,
        stockAnnual: s,
        bonusAnnual: bo,
        totalComp: total,
        source: 'levels_fyi',
        sourceUrl,
      });
    }
  }

  return out;
}

/**
 * Parses either raw JSON/CSV/TSV text or an already-parsed JSON value into
 * structured compensation benchmarks and open jobs.
 */
export function parseExternalCompText(
  rawText: string,
  opts: { defaultCompany?: string | null; defaultSource?: CompSource; employerKeyOverride?: string | null } = {},
): ParsedExternalPayload {
  const trimmed = rawText.trim();
  if (!trimmed) return { benchmarks: [], jobs: [], skipped: 0 };
  if (trimmed.includes('# Levels.fyi') || trimmed.includes('### Levels Breakdown') || trimmed.includes('### Job Families')) {
    const mdBenchmarks = parseLevelsMarkdown(trimmed, {
      defaultCompany: opts.defaultCompany,
      employerKeyOverride: opts.employerKeyOverride,
    });
    if (mdBenchmarks.length > 0) return { benchmarks: mdBenchmarks, jobs: [], skipped: 0 };
  }
  const rowsResult = findRows(trimmed, MAX_ROWS, 0, () => 0, () => true);
  if (rowsResult.ok) {
    return parseExternalRecords(rowsResult.rows, opts);
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const list = extractObjectList(parsed);
    return parseExternalRecords(list, opts);
  } catch {
    return { benchmarks: [], jobs: [], skipped: 1 };
  }
}

export function extractObjectList(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object' && !Array.isArray(item));
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    for (const key of ['items', 'data', 'compensations', 'salaries', 'results', 'rows', 'records', 'jobs']) {
      if (Array.isArray(obj[key])) {
        return extractObjectList(obj[key]);
      }
    }
    if ('company' in obj || 'companyName' in obj || 'title' in obj || 'roleTitle' in obj) {
      return [obj];
    }
  }
  return [];
}

export interface CompBenchmarkItem {
  id: number;
  employerKey: string;
  companyName: string;
  roleTitle: string;
  level: string | null;
  location: string | null;
  yearsExperience: number | null;
  yearsAtCompany: number | null;
  currency: string;
  baseSalary: number;
  stockAnnual: number;
  bonusAnnual: number;
  totalComp: number;
  totalCompUsd: number | null;
  source: string;
  sourceUrl: string | null;
  recordedAt: Date;
}

export interface LevelBreakdown {
  level: string;
  count: number;
  medianBaseUsd: number;
  medianStockUsd: number;
  medianBonusUsd: number;
  medianTotalUsd: number;
  avgYearsExperience: number | null;
}

export interface CompanyCompSummary {
  employerKey: string;
  companyName: string;
  count: number;
  medianBaseUsd: number | null;
  medianStockUsd: number | null;
  medianBonusUsd: number | null;
  medianTotalUsd: number | null;
  p25TotalUsd: number | null;
  p75TotalUsd: number | null;
  avgYearsExperience: number | null;
  levels: LevelBreakdown[];
  locations: string[];
  sources: string[];
}

export function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0]!;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const weight = idx - lo;
  return Math.round(sorted[lo]! * (1 - weight) + sorted[hi]! * weight);
}

function usdOf(amount: number, currency: string): number {
  return toUsdPerYear(amount, currency, 'year') ?? amount;
}

export function summarizeCompanyComp(rows: readonly CompBenchmarkItem[]): CompanyCompSummary | null {
  if (rows.length === 0) return null;
  const first = rows[0]!;
  const bases = rows.map((r) => usdOf(r.baseSalary, r.currency)).sort((a, b) => a - b);
  const stocks = rows.map((r) => (r.stockAnnual > 0 ? usdOf(r.stockAnnual, r.currency) : 0)).sort((a, b) => a - b);
  const bonuses = rows.map((r) => (r.bonusAnnual > 0 ? usdOf(r.bonusAnnual, r.currency) : 0)).sort((a, b) => a - b);
  const totals = rows.map((r) => r.totalCompUsd ?? usdOf(r.totalComp, r.currency)).sort((a, b) => a - b);
  const yoes = rows.map((r) => r.yearsExperience).filter((v): v is number => v !== null);
  const avgYearsExperience = yoes.length > 0 ? Math.round((yoes.reduce((a, b) => a + b, 0) / yoes.length) * 10) / 10 : null;

  const byLevelMap = new Map<string, CompBenchmarkItem[]>();
  for (const r of rows) {
    const lvl = r.level?.trim() || 'Unspecified';
    const list = byLevelMap.get(lvl) ?? [];
    list.push(r);
    byLevelMap.set(lvl, list);
  }

  const levels: LevelBreakdown[] = [...byLevelMap.entries()]
    .map(([level, items]) => {
      const lBases = items.map((i) => usdOf(i.baseSalary, i.currency)).sort((a, b) => a - b);
      const lStocks = items.map((i) => (i.stockAnnual > 0 ? usdOf(i.stockAnnual, i.currency) : 0)).sort((a, b) => a - b);
      const lBonuses = items.map((i) => (i.bonusAnnual > 0 ? usdOf(i.bonusAnnual, i.currency) : 0)).sort((a, b) => a - b);
      const lTotals = items.map((i) => i.totalCompUsd ?? usdOf(i.totalComp, i.currency)).sort((a, b) => a - b);
      const lYoes = items.map((i) => i.yearsExperience).filter((v): v is number => v !== null);
      return {
        level,
        count: items.length,
        medianBaseUsd: percentile(lBases, 0.5) ?? 0,
        medianStockUsd: percentile(lStocks, 0.5) ?? 0,
        medianBonusUsd: percentile(lBonuses, 0.5) ?? 0,
        medianTotalUsd: percentile(lTotals, 0.5) ?? 0,
        avgYearsExperience: lYoes.length > 0 ? Math.round((lYoes.reduce((a, b) => a + b, 0) / lYoes.length) * 10) / 10 : null,
      };
    })
    .sort((a, b) => b.medianTotalUsd - a.medianTotalUsd);

  const locations = [...new Set(rows.map((r) => r.location).filter((l): l is string => Boolean(l)))].slice(0, 8);
  const sources = [...new Set(rows.map((r) => r.source))];

  return {
    employerKey: first.employerKey,
    companyName: first.companyName,
    count: rows.length,
    medianBaseUsd: percentile(bases, 0.5),
    medianStockUsd: percentile(stocks, 0.5),
    medianBonusUsd: percentile(bonuses, 0.5),
    medianTotalUsd: percentile(totals, 0.5),
    p25TotalUsd: percentile(totals, 0.25),
    p75TotalUsd: percentile(totals, 0.75),
    avgYearsExperience,
    levels,
    locations,
    sources,
  };
}

export interface OfferMarketComparison {
  sampleSize: number;
  medianBaseUsd: number;
  medianStockUsd: number;
  medianBonusUsd: number;
  medianTotalUsd: number;
  offerCashUsd: number | null;
  cashVsMedianBasePct: number | null;
}

export function compareOfferToMarket(
  offerCashUsd: number | null,
  summary: CompanyCompSummary | null,
): OfferMarketComparison | null {
  if (!summary || summary.count === 0 || summary.medianBaseUsd === null || summary.medianTotalUsd === null) return null;
  const cashVsMedianBasePct =
    offerCashUsd !== null && summary.medianBaseUsd > 0
      ? Math.round(((offerCashUsd - summary.medianBaseUsd) / summary.medianBaseUsd) * 100)
      : null;
  return {
    sampleSize: summary.count,
    medianBaseUsd: summary.medianBaseUsd,
    medianStockUsd: summary.medianStockUsd ?? 0,
    medianBonusUsd: summary.medianBonusUsd ?? 0,
    medianTotalUsd: summary.medianTotalUsd,
    offerCashUsd,
    cashVsMedianBasePct,
  };
}
