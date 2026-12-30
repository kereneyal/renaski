import { Prisma, type CompBenchmark } from '../generated/prisma/client';
import { keepEdited, readManualEdits } from '../jobs/manual-edits';
import { recordEvent } from '../audit/store';
import { prisma } from '../db';
import { employerKey } from '../employer';
import { parseLocation } from '../location';
import { formatNumber } from '../i18n/format';
import { t } from '../i18n/t';
import type { MessageKey } from '../i18n/catalog';
import { logger } from '../logger';
import { readSecretJson, SECRET_ACCOUNTS, updateSecretJson } from '../secrets/vault';
import { SETTINGS_ID } from '../settings';
import type { NormalizedJob } from '../types';
import {
  CompSyncConfigSchema,
  defaultCompSyncConfig,
  parseCompSyncConfig,
  prepareCompBenchmark,
  summarizeCompanyComp,
  withoutLevelsFyi,
  type CompBenchmarkFields,
  type CompBenchmarkItem,
  type CompanyCompSummary,
  type CompSyncConfig,
  type PreparedCompBenchmark,
  inferredLevelsFyiJobs,
  inferredLevelsFyiRows,
} from './model';
import { CompProviderError, fetchApifyComp, fetchRatelysComp, type CompProviderIo, type CompRefusal } from './providers';

/*
 * Single writer for `comp_benchmark`, `AppSettings.compSync`, and
 * `SECRET_ACCOUNTS.compCredentials`. Every mutation records an event in the
 * activity log (`event`).
 *
 * Every reader of `comp_benchmark` goes through `visibleWhere`: while
 * `compSync.hideLevelsFyi` is on (the default), a row that is certainly
 * Levels.fyi's (`model.ts:isLevelsFyiRow`) stays stored and leaves the lists,
 * the company summaries and the offer comparison. Switching it off shows them
 * again; nothing is deleted or rewritten.
 */

/** Same rule as `isLevelsFyiRow`, as a query. A NULL address is kept (SQL NOT would drop it). */
export const LEVELS_FYI_ROWS: Prisma.CompBenchmarkWhereInput = {
  OR: [{ source: 'levels_fyi' }, { sourceUrl: { contains: 'levels.fyi', mode: 'insensitive' } }],
};

const visibleWhere = async (): Promise<Prisma.CompBenchmarkWhereInput> => {
  const cfg = await getCompSyncConfig();
  const hide: Prisma.CompBenchmarkWhereInput[] = [];
  if (cfg.hideLevelsFyi) {
    hide.push({ source: { not: 'levels_fyi' } }, { OR: [{ sourceUrl: null }, { NOT: { sourceUrl: { contains: 'levels.fyi', mode: 'insensitive' } } }] });
  }
  if (cfg.hideInferredLevelsFyi) hide.push({ NOT: inferredLevelsFyiRows() });
  return hide.length > 0 ? { AND: hide } : {};
};

/** How many stored rows are Levels.fyi's (shown or hidden). */
export async function countLevelsFyiRows(): Promise<number> {
  return prisma.compBenchmark.count({ where: LEVELS_FYI_ROWS });
}

/** What the inference covers (`model.ts:inferredLevelsFyiRows` / `Jobs`), shown or hidden. */
export async function countInferredLevelsFyi(): Promise<{ rows: number; jobs: number }> {
  const [rows, jobs] = await Promise.all([
    prisma.compBenchmark.count({ where: inferredLevelsFyiRows() }),
    prisma.job.count({ where: inferredLevelsFyiJobs() }),
  ]);
  return { rows, jobs };
}

/** The job lists' filter: null while the inferred jobs are shown. */
export async function hiddenInferredJobs(): Promise<Prisma.JobWhereInput | null> {
  return (await getCompSyncConfig()).hideInferredLevelsFyi ? { NOT: inferredLevelsFyiJobs() } : null;
}

const REFUSAL: Record<CompRefusal, MessageKey> = {
  'no-endpoint': 'comp.sync.refused.noEndpoint',
  'levels-fyi': 'comp.sync.refused.levelsFyi',
  'no-actor': 'comp.sync.refused.noActor',
};

const APIFY_ENV_VAR = 'APIFY_TOKEN';

export type ApifyTokenOrigin = 'vault' | 'env' | 'none';

export async function getApifyToken(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ token: string | null; origin: ApifyTokenOrigin }> {
  const stored = await readSecretJson(SECRET_ACCOUNTS.compCredentials);
  if (stored && typeof stored === 'object' && 'apifyToken' in stored) {
    const val = (stored as { apifyToken?: unknown }).apifyToken;
    if (typeof val === 'string' && val.trim().length > 0) {
      return { token: val.trim(), origin: 'vault' };
    }
  }
  const fromEnv = env[APIFY_ENV_VAR]?.trim();
  if (fromEnv && fromEnv.length > 0) {
    return { token: fromEnv, origin: 'env' };
  }
  return { token: null, origin: 'none' };
}

export async function setApifyToken(rawToken: string): Promise<void> {
  const value = rawToken.trim();
  await updateSecretJson(SECRET_ACCOUNTS.compCredentials, (held) => {
    if (value.length === 0) delete held.apifyToken;
    else held.apifyToken = value;
    return held;
  });
  logger.info({ stored: value.length > 0 }, 'compensation: apify token updated');
  await recordEvent({
    actor: 'user',
    action: value.length > 0 ? 'secret.set' : 'secret.removed',
    entityType: 'comp-key',
    entityId: 'apify_token',
  });
}

export async function getCompSyncConfig(): Promise<CompSyncConfig> {
  const row = await prisma.appSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { compSync: true },
  });
  return parseCompSyncConfig(row?.compSync ?? defaultCompSyncConfig());
}

export async function setCompSyncConfig(input: CompSyncConfig): Promise<CompSyncConfig> {
  const validated = CompSyncConfigSchema.parse(input);
  const jsonValue = validated as unknown as Prisma.InputJsonValue;
  await prisma.appSettings.upsert({
    where: { id: SETTINGS_ID },
    update: { compSync: jsonValue },
    create: { id: SETTINGS_ID, compSync: jsonValue },
  });
  await recordEvent({
    actor: 'user',
    action: 'comp.settings.updated',
    entityType: 'app_settings',
    entityId: SETTINGS_ID,
    details: {
      autoSync: validated.autoSync,
      ratelysEnabled: validated.ratelysEnabled,
      apifyEnabled: validated.apifyEnabled,
      apifyMode: validated.apifyMode,
      apifyActor: validated.apifyActor,
      importJobs: validated.importJobs,
    },
  });
  return validated;
}

function toCompItem(row: CompBenchmark): CompBenchmarkItem {
  return {
    id: row.id,
    employerKey: row.employerKey,
    companyName: row.companyName,
    roleTitle: row.roleTitle,
    level: row.level,
    location: row.location,
    yearsExperience: row.yearsExperience,
    yearsAtCompany: row.yearsAtCompany,
    currency: row.currency,
    baseSalary: row.baseSalary,
    stockAnnual: row.stockAnnual,
    bonusAnnual: row.bonusAnnual,
    totalComp: row.totalComp,
    totalCompUsd: row.totalCompUsd,
    source: row.source,
    sourceUrl: row.sourceUrl,
    recordedAt: row.recordedAt,
  };
}

export async function saveCompBenchmarks(
  items: readonly PreparedCompBenchmark[],
  actor: 'user' | 'system' = 'user',
): Promise<{ added: number; updated: number }> {
  if (items.length === 0) return { added: 0, updated: 0 };
  const keys = items.map((i) => i.dedupKey);
  const existing = new Set(
    (await prisma.compBenchmark.findMany({ where: { dedupKey: { in: keys } }, select: { dedupKey: true } })).map(
      (r) => r.dedupKey,
    ),
  );
  let added = 0;
  let updated = 0;
  for (const item of items) {
    await prisma.compBenchmark.upsert({
      where: { dedupKey: item.dedupKey },
      create: item,
      update: {
        companyName: item.companyName,
        roleTitle: item.roleTitle,
        level: item.level,
        location: item.location,
        yearsExperience: item.yearsExperience,
        yearsAtCompany: item.yearsAtCompany,
        currency: item.currency,
        baseSalary: item.baseSalary,
        stockAnnual: item.stockAnnual,
        bonusAnnual: item.bonusAnnual,
        totalComp: item.totalComp,
        totalCompUsd: item.totalCompUsd,
        sourceUrl: item.sourceUrl,
        recordedAt: new Date(),
      },
    });
    if (existing.has(item.dedupKey)) updated++;
    else added++;
  }
  await recordEvent({
    actor,
    action: 'comp.benchmarks.saved',
    entityType: 'comp_benchmark',
    entityId: items[0]?.employerKey ?? 'batch',
    details: { added, updated, total: items.length },
  });
  return { added, updated };
}

export async function createManualBenchmark(input: CompBenchmarkFields): Promise<CompBenchmarkItem | null> {
  const prepared = prepareCompBenchmark(input);
  if (!prepared) return null;
  const row = await prisma.compBenchmark.upsert({
    where: { dedupKey: prepared.dedupKey },
    create: prepared,
    update: {
      companyName: prepared.companyName,
      roleTitle: prepared.roleTitle,
      level: prepared.level,
      location: prepared.location,
      yearsExperience: prepared.yearsExperience,
      yearsAtCompany: prepared.yearsAtCompany,
      currency: prepared.currency,
      baseSalary: prepared.baseSalary,
      stockAnnual: prepared.stockAnnual,
      bonusAnnual: prepared.bonusAnnual,
      totalComp: prepared.totalComp,
      totalCompUsd: prepared.totalCompUsd,
      sourceUrl: prepared.sourceUrl,
      recordedAt: new Date(),
    },
  });
  await recordEvent({
    actor: 'user',
    action: 'comp.benchmark.created',
    entityType: 'comp_benchmark',
    entityId: row.id,
    details: { employerKey: row.employerKey, source: row.source },
  });
  return toCompItem(row);
}

export async function deleteCompBenchmark(id: number): Promise<boolean> {
  const done = await prisma.compBenchmark.deleteMany({ where: { id } });
  if (done.count === 0) return false;
  await recordEvent({
    actor: 'user',
    action: 'comp.benchmark.deleted',
    entityType: 'comp_benchmark',
    entityId: id,
  });
  return true;
}

export async function listCompBenchmarks(
  filter: { employerKey?: string; q?: string; source?: string; limit?: number } = {},
): Promise<CompBenchmarkItem[]> {
  const where: Prisma.CompBenchmarkWhereInput = { AND: [await visibleWhere()] };
  if (filter.employerKey) where.employerKey = filter.employerKey;
  if (filter.source) where.source = filter.source;
  if (filter.q && filter.q.trim().length > 0) {
    const q = filter.q.trim();
    where.OR = [
      { companyName: { contains: q, mode: 'insensitive' } },
      { roleTitle: { contains: q, mode: 'insensitive' } },
      { level: { contains: q, mode: 'insensitive' } },
      { location: { contains: q, mode: 'insensitive' } },
    ];
  }
  const rows = await prisma.compBenchmark.findMany({
    where,
    orderBy: [{ totalCompUsd: 'desc' }, { recordedAt: 'desc' }, { id: 'desc' }],
    take: filter.limit ?? 200,
  });
  return rows.map(toCompItem);
}

export async function compCompanies(): Promise<{ employerKey: string; companyName: string; count: number }[]> {
  const rows = await prisma.compBenchmark.groupBy({
    by: ['employerKey'],
    where: await visibleWhere(),
    _count: true,
    _max: { companyName: true },
    orderBy: { employerKey: 'asc' },
  });
  return rows.map((r) => ({
    employerKey: r.employerKey,
    companyName: r._max.companyName ?? r.employerKey,
    count: r._count,
  }));
}

export async function getCompanyCompSummary(companyNameOrKey: string): Promise<CompanyCompSummary | null> {
  const key = employerKey(companyNameOrKey) || companyNameOrKey.trim().toLowerCase();
  if (!key) return null;
  const rows = await listCompBenchmarks({ employerKey: key, limit: 500 });
  return summarizeCompanyComp(rows);
}

export async function getCompanyCompSummaries(
  keys: readonly string[],
): Promise<Map<string, CompanyCompSummary>> {
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  const out = new Map<string, CompanyCompSummary>();
  if (uniqueKeys.length === 0) return out;
  const rows = await prisma.compBenchmark.findMany({
    where: { AND: [{ employerKey: { in: uniqueKeys } }, await visibleWhere()] },
    orderBy: [{ totalCompUsd: 'desc' }, { id: 'desc' }],
  });
  const byKey = new Map<string, CompBenchmarkItem[]>();
  for (const r of rows) {
    const list = byKey.get(r.employerKey) ?? [];
    list.push(toCompItem(r));
    byKey.set(r.employerKey, list);
  }
  for (const [key, list] of byKey) {
    const summary = summarizeCompanyComp(list);
    if (summary) out.set(key, summary);
  }
  return out;
}

export async function ingestExternalJobs(
  jobs: readonly Omit<NormalizedJob, 'companyId'>[],
  employerKeyOverride?: string,
): Promise<number> {
  if (jobs.length === 0) return 0;
  const source = await prisma.company.upsert({
    where: { atsType_atsToken: { atsType: 'IMPORT', atsToken: 'comp-sync' } },
    update: {},
    create: {
      name: 'Market & Comp Sync',
      atsType: 'IMPORT',
      atsToken: 'comp-sync',
      active: false,
    },
  });
  let upserted = 0;
  const editsByExternalId = new Map(
    (await prisma.job.findMany({ where: { companyId: source.id, manualEdits: { not: Prisma.AnyNull } }, select: { externalId: true, manualEdits: true } })).map((r) => [r.externalId, r.manualEdits]),
  );
  for (const job of jobs) {
    const loc = parseLocation(job.location, job.locationHints);
    const key = employerKeyOverride || (job.employer ? employerKey(job.employer) : null) || null;
    await prisma.job.upsert({
      where: { companyId_externalId: { companyId: source.id, externalId: job.externalId } },
      create: {
        companyId: source.id,
        externalId: job.externalId,
        title: job.title,
        location: job.location,
        workplace: loc.workplace,
        countries: loc.countries,
        regions: loc.regions,
        locationSource: loc.source,
        url: job.url,
        description: job.description,
        postedAt: job.postedAt,
        postedAtKnown: !job.undated,
        employer: job.employer ?? null,
        employerKey: key,
        status: 'NEW',
      },
      // A correction the person made (ADR 1076) is not written over by the next sync.
      update: keepEdited(
        {
          title: job.title,
          location: job.location,
          workplace: loc.workplace,
          countries: loc.countries,
          regions: loc.regions,
          locationSource: loc.source,
          url: job.url,
          description: job.description,
          employer: job.employer ?? undefined,
          employerKey: key ?? undefined,
        },
        readManualEdits(editsByExternalId.get(job.externalId) ?? null),
      ),
    });
    upserted++;
  }
  return upserted;
}

export interface SyncCompResult {
  companyName: string;
  benchmarksAdded: number;
  benchmarksUpdated: number;
  jobsImported: number;
  providersRun: string[];
  errors: string[];
  /** What a provider declined to do, worded for the person (no request was made). */
  refusals: string[];
}

/**
 * Runs enabled external compensation & job providers (Ratelys Public API and/or
 * Apify REST/MCP) for `companyName`, persists benchmarks and optional open jobs.
 * Nothing from Levels.fyi is read or kept (`withoutLevelsFyi`).
 */
export async function syncCompanyCompensation(
  companyName: string,
  opts: {
    actor?: 'user' | 'system';
    io?: CompProviderIo;
  } = {},
): Promise<SyncCompResult> {
  const trimmed = companyName.trim();
  const targetEmployerKey = employerKey(trimmed) || trimmed.toLowerCase();
  const cfg = await getCompSyncConfig();
  const { token } = await getApifyToken();
  const benchmarks: PreparedCompBenchmark[] = [];
  const jobs: Omit<NormalizedJob, 'companyId'>[] = [];
  const providersRun: string[] = [];
  const errors: string[] = [];
  const refusals: string[] = [];
  const failed = (err: unknown, fallback: string): void => {
    if (err instanceof CompProviderError && err.refusal) {
      const words = t(REFUSAL[err.refusal]);
      if (!refusals.includes(words)) refusals.push(words);
    } else errors.push(err instanceof Error ? err.message : fallback);
  };

  if (cfg.ratelysEnabled) {
    providersRun.push('ratelys');
    try {
      const res = await fetchRatelysComp(trimmed, {
        baseUrl: cfg.ratelysUrl,
        maxItems: cfg.maxItemsPerSync,
        io: opts.io,
      });
      benchmarks.push(...res.benchmarks);
      jobs.push(...res.jobs);
    } catch (err) {
      failed(err, 'Ratelys sync failed');
    }
  }

  if (cfg.apifyEnabled && token) {
    providersRun.push(`apify:${cfg.apifyMode}`);
    try {
      const res = await fetchApifyComp(trimmed, {
        token,
        actor: cfg.apifyActor,
        mode: cfg.apifyMode,
        maxItems: cfg.maxItemsPerSync,
        io: opts.io,
      });
      benchmarks.push(...res.benchmarks);
      jobs.push(...res.jobs);
    } catch (err) {
      failed(err, 'Apify sync failed');
    }
  } else if (cfg.apifyEnabled && !token) {
    errors.push('Apify is enabled, but APIFY_TOKEN is not configured');
  }

  // A provider may relay Levels.fyi data; it is never stored (its terms, 2(b)(c)).
  const kept = withoutLevelsFyi({ benchmarks, jobs, skipped: 0 });
  if (kept.dropped > 0) refusals.push(t('comp.sync.levelsFyiLeftOut', { count: formatNumber(kept.dropped) }));
  const saved = await saveCompBenchmarks(kept.payload.benchmarks, opts.actor ?? 'user');
  const keptJobs = kept.payload.jobs;
  const jobsImported =
    cfg.importJobs && keptJobs.length > 0 ? await ingestExternalJobs(keptJobs, targetEmployerKey || undefined) : 0;

  return {
    companyName: trimmed,
    benchmarksAdded: saved.added,
    benchmarksUpdated: saved.updated,
    jobsImported,
    providersRun,
    errors,
    refusals,
  };
}

/**
 * Automatic background compensation sync run during a fetch tick when
 * `compSync.autoSync` is enabled: syncs up to `maxCompanies` target companies
 * that have no stored compensation benchmarks yet.
 */
export async function runAutoCompSyncTick(maxCompanies = 2): Promise<number> {
  const cfg = await getCompSyncConfig();
  if (!cfg.autoSync) return 0;
  const targets = await prisma.targetCompany.findMany({
    where: { interest: { in: ['very_interested', 'interested'] } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    take: 25,
    select: { name: true, employerKey: true },
  });
  if (targets.length === 0) return 0;
  const covered = new Set(
    (
      await prisma.compBenchmark.groupBy({
        by: ['employerKey'],
        where: { employerKey: { in: targets.map((t) => t.employerKey) } },
      })
    ).map((r) => r.employerKey),
  );
  const lacking = targets.filter((t) => !covered.has(t.employerKey)).slice(0, maxCompanies);
  let synced = 0;
  for (const target of lacking) {
    try {
      await syncCompanyCompensation(target.name, { actor: 'system' });
      synced++;
    } catch (err) {
      logger.warn({ err, company: target.name }, 'compensation: auto-sync failed for company');
    }
  }
  return synced;
}
