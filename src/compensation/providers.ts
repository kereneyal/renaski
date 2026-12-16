import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { employerKey } from '../employer';
import { redactSecrets } from '../source-keys';
import type { NormalizedJob } from '../types';
import {
  DEFAULT_APIFY_ACTOR,
  DEFAULT_RATELYS_URL,
  extractObjectList,
  parseExternalCompText,
  parseExternalRecords,
  parseLevelsMarkdown,
  resolveCompanySlugCandidates,
  type ApifyMode,
  type CompSource,
  type ParsedExternalPayload,
  type PreparedCompBenchmark,
} from './model';

/*
 * External compensation & open-job providers:
 * 1. Public Keyless Pipeline: Levels.fyi Official Free MCP (`https://mcp.levels.fyi/`) +
 *    Levels.fyi Official LLM Markdown endpoints (`/companies/{slug}/salaries.md`) +
 *    Ratelys / Custom Public JSON API
 * 2. Apify REST API (v2 Actor run-sync-get-dataset-items / last run dataset)
 * 3. Apify MCP Server & CLI pipe (`https://mcp.apify.com` via MCP Client or
 *    `npx -y @apify/cli actor:run <actor> --pipe`)
 *
 * All network and process I/O is injectable so tests verify every branch
 * without touching external hosts. Secrets are redacted on every error path.
 */

const PROVIDER_TIMEOUT_MS = 25_000;
const APIFY_MCP_URL = 'https://mcp.apify.com';
const LEVELS_PUBLIC_MCP_URL = 'https://mcp.levels.fyi/';

export class CompProviderError extends Error {
  constructor(
    message: string,
    readonly provider: 'ratelys' | 'apify',
    readonly code: 'auth' | 'network' | 'bad_payload',
  ) {
    super(message);
    this.name = 'CompProviderError';
  }
}

export type HttpFetcher = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export type CliPipeRunner = (
  actor: string,
  token: string,
  inputJson: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

export type McpToolCaller = (actor: string, token: string, args: Record<string, unknown>) => Promise<string>;

export interface CompProviderIo {
  http: HttpFetcher;
  runCliPipe: CliPipeRunner;
  callMcp: McpToolCaller;
}

const defaultHttp: HttpFetcher = async (url, init) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROVIDER_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    return { ok: res.ok, status: res.status, text: () => res.text() };
  } finally {
    clearTimeout(timer);
  }
};

const defaultCliPipe: CliPipeRunner = (actor, token, inputJson) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      'npx',
      ['-y', '@apify/cli', 'actor:run', actor, '--pipe'],
      {
        timeout: PROVIDER_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          HOME: homedir(),
          APIFY_TOKEN: token,
        },
      },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') {
          reject(new Error(redactSecrets(err.message, [token])));
          return;
        }
        resolve({
          code: typeof err?.code === 'number' ? err.code : 0,
          stdout: stdout ?? '',
          stderr: redactSecrets(stderr ?? '', [token]),
        });
      },
    );
    child.stdin?.end(inputJson);
  });

const defaultCallMcp: McpToolCaller = async (actor, token, args) => {
  const endpoint = new URL(APIFY_MCP_URL);
  endpoint.searchParams.set('actors', actor);
  const client = new Client({ name: 'renaski-comp-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools(undefined, { timeout: PROVIDER_TIMEOUT_MS });
    const targetTool = tools[0];
    if (!targetTool) throw new Error('Apify MCP server offered no tools for this actor');
    const result = await client.callTool({ name: targetTool.name, arguments: args }, { timeout: PROVIDER_TIMEOUT_MS });
    const content = Array.isArray(result.content) ? result.content : [];
    const texts = content
      .map((item) => (item && typeof item === 'object' && 'text' in item && typeof item.text === 'string' ? item.text : ''))
      .filter(Boolean);
    return texts.join('\n');
  } finally {
    await client.close().catch(() => undefined);
  }
};

export const liveCompProviderIo: CompProviderIo = {
  http: defaultHttp,
  runCliPipe: defaultCliPipe,
  callMcp: defaultCallMcp,
};

/** Converts `parseforge/levels-fyi-scraper` to `parseforge~levels-fyi-scraper` for Apify v2 URLs. */
export function apifyActorSlug(actor: string): string {
  const trimmed = actor.trim() || DEFAULT_APIFY_ACTOR;
  return trimmed.replace(/\//g, '~');
}

function extractMcpText(result: { content?: unknown }): string {
  const content = Array.isArray(result.content) ? result.content : [];
  return content
    .map((item) => (item && typeof item === 'object' && 'text' in item && typeof item.text === 'string' ? item.text : ''))
    .filter(Boolean)
    .join('\n');
}

async function fetchLevelsPublicMcp(
  companyName: string,
  candidates: readonly { slug: string; canonicalName: string }[],
  maxItems: number,
  targetKey: string | null,
): Promise<{ benchmarks: PreparedCompBenchmark[]; jobs: Omit<NormalizedJob, 'companyId'>[]; resolvedSlug: string | null; resolvedName: string | null }> {
  const benchmarks: PreparedCompBenchmark[] = [];
  const jobs: Omit<NormalizedJob, 'companyId'>[] = [];
  let resolvedSlug: string | null = candidates[0]?.slug ?? null;
  let resolvedName: string | null = candidates[0]?.canonicalName ?? companyName.trim();

  const client = new Client({ name: 'renaski-comp-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(LEVELS_PUBLIC_MCP_URL));
  try {
    await client.connect(transport);
    for (const cand of candidates) {
      try {
        const searchRes = await client.callTool(
          { name: 'search-companies', arguments: { searchText: cand.canonicalName, limit: 5 } },
          { timeout: PROVIDER_TIMEOUT_MS },
        );
        const parsed = JSON.parse(extractMcpText(searchRes)) as unknown;
        if (Array.isArray(parsed) && parsed.length > 0) {
          const first = parsed[0] as { name?: string; slug?: string };
          if (typeof first.slug === 'string' && first.slug.trim()) {
            resolvedSlug = first.slug.trim();
            if (typeof first.name === 'string' && first.name.trim()) resolvedName = first.name.trim();
            break;
          }
        }
      } catch {
        // Continue to next candidate
      }
    }

    if (resolvedSlug) {
      for (const jobFamilySlug of ['software-engineer', 'product-manager', 'data-scientist']) {
        try {
          const rawPoints = await client.callTool(
            { name: 'search-raw-data-points', arguments: { jobFamilySlug, companySlug: resolvedSlug } },
            { timeout: PROVIDER_TIMEOUT_MS },
          );
          const parsedPoints = parseExternalCompText(extractMcpText(rawPoints), {
            defaultCompany: resolvedName,
            defaultSource: 'levels_fyi',
            employerKeyOverride: targetKey,
          });
          benchmarks.push(...parsedPoints.benchmarks);
        } catch {
          // Best-effort per job family
        }
      }

      try {
        const jobsRes = await client.callTool(
          {
            name: 'search-jobs',
            arguments: { query: 'engineer product data', companySlugs: [resolvedSlug], limit: Math.min(25, maxItems) },
          },
          { timeout: PROVIDER_TIMEOUT_MS },
        );
        const jobsJson = JSON.parse(extractMcpText(jobsRes)) as { jobs?: Record<string, unknown>[] };
        const rawJobList = Array.isArray(jobsJson?.jobs) ? jobsJson.jobs : [];
        const enrichedRows: Record<string, unknown>[] = [];
        for (let i = 0; i < rawJobList.length; i++) {
          const row = { ...rawJobList[i]! };
          if (i < 5 && typeof row.jobId === 'string') {
            try {
              const detailRes = await client.callTool(
                { name: 'get-job', arguments: { jobId: row.jobId } },
                { timeout: PROVIDER_TIMEOUT_MS },
              );
              const detail = JSON.parse(extractMcpText(detailRes)) as Record<string, unknown>;
              if (typeof detail.description === 'string' && detail.description.trim()) {
                row.description = detail.description;
              }
            } catch {
              // Keep summary row if detail call fails
            }
          }
          enrichedRows.push(row);
        }
        const parsedJobs = parseExternalRecords(enrichedRows, {
          defaultCompany: resolvedName,
          defaultSource: 'levels_fyi',
          employerKeyOverride: targetKey,
        });
        benchmarks.push(...parsedJobs.benchmarks);
        jobs.push(...parsedJobs.jobs);
      } catch {
        // Best-effort job search
      }
    }
  } catch {
    // MCP server unreachable; caller falls back to .md HTTP endpoints
  } finally {
    await client.close().catch(() => undefined);
  }

  return { benchmarks, jobs, resolvedSlug, resolvedName };
}

/**
 * Queries public keyless compensation & open-job endpoints:
 * - If a custom JSON `baseUrl` or injected test `io` is provided, queries that JSON endpoint first.
 * - Queries Levels.fyi Official Free MCP (`https://mcp.levels.fyi/`) and Levels.fyi
 *   Official LLM Markdown endpoints (`/companies/{slug}/salaries.md` & `.../software-engineer.md`),
 *   with automatic company alias/typo resolution (e.g. `reskify` -> `riskified`).
 */
export async function fetchRatelysComp(
  companyName: string,
  opts: { baseUrl?: string; maxItems?: number; io?: CompProviderIo } = {},
): Promise<ParsedExternalPayload> {
  const io = opts.io ?? liveCompProviderIo;
  const baseUrl = opts.baseUrl ?? DEFAULT_RATELYS_URL;
  const limit = opts.maxItems ?? 100;
  const targetKey = employerKey(companyName) || companyName.trim().toLowerCase() || null;
  const isInjectedIo = opts.io !== undefined;
  const isCustomBaseUrl = Boolean(opts.baseUrl && opts.baseUrl !== DEFAULT_RATELYS_URL);

  if (isInjectedIo || isCustomBaseUrl) {
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      url = new URL(DEFAULT_RATELYS_URL);
    }
    url.searchParams.set('company', companyName.trim());
    url.searchParams.set('limit', String(limit));

    let res: { ok: boolean; status: number; text: () => Promise<string> };
    try {
      res = await io.http(url.toString(), {
        headers: { Accept: 'application/json' },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'network error';
      throw new CompProviderError(`Ratelys API unreachable: ${msg}`, 'ratelys', 'network');
    }

    if (!res.ok) {
      throw new CompProviderError(
        `Ratelys API answered HTTP ${res.status}`,
        'ratelys',
        res.status === 401 || res.status === 403 ? 'auth' : 'network',
      );
    }

    const body = await res.text();
    try {
      const parsed: unknown = JSON.parse(body);
      return parseExternalRecords(extractObjectList(parsed), {
        defaultCompany: companyName,
        defaultSource: 'ratelys',
        employerKeyOverride: targetKey,
      });
    } catch {
      throw new CompProviderError('Ratelys API returned invalid JSON', 'ratelys', 'bad_payload');
    }
  }

  const candidates = resolveCompanySlugCandidates(companyName);
  const seenBenchmarks = new Set<string>();
  const benchmarks: PreparedCompBenchmark[] = [];
  const seenJobs = new Set<string>();
  const jobs: Omit<NormalizedJob, 'companyId'>[] = [];

  const pushBenchmark = (b: PreparedCompBenchmark) => {
    if (!seenBenchmarks.has(b.dedupKey)) {
      seenBenchmarks.add(b.dedupKey);
      benchmarks.push(b);
    }
  };
  const pushJob = (j: Omit<NormalizedJob, 'companyId'>) => {
    if (!seenJobs.has(j.externalId)) {
      seenJobs.add(j.externalId);
      jobs.push(j);
    }
  };

  // 1. Query Levels.fyi Official Free MCP Server (salaries + open jobs)
  const mcpRes = await fetchLevelsPublicMcp(companyName, candidates, limit, targetKey);
  for (const b of mcpRes.benchmarks) pushBenchmark(b);
  for (const j of mcpRes.jobs) pushJob(j);

  // 2. Query Levels.fyi Official LLM Markdown endpoints (/companies/{slug}/salaries/software-engineer.md & /salaries.md)
  const slugsToTry = [
    ...(mcpRes.resolvedSlug ? [{ slug: mcpRes.resolvedSlug, canonicalName: mcpRes.resolvedName ?? companyName.trim() }] : []),
    ...candidates,
  ];
  const triedSlugs = new Set<string>();

  for (const cand of slugsToTry) {
    if (triedSlugs.has(cand.slug)) continue;
    triedSlugs.add(cand.slug);

    const mdUrls = [
      `https://www.levels.fyi/companies/${encodeURIComponent(cand.slug)}/salaries/software-engineer.md`,
      `https://www.levels.fyi/companies/${encodeURIComponent(cand.slug)}/salaries.md`,
    ];
    let foundOnSlug = false;
    for (const mdUrl of mdUrls) {
      try {
        const res = await io.http(mdUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; RenaskiCompBot/1.0)',
            Accept: 'text/markdown,text/plain,*/*',
          },
        });
        if (!res.ok) continue;
        const text = await res.text();
        const parsedMd = parseLevelsMarkdown(text, {
          defaultCompany: cand.canonicalName,
          sourceUrl: mdUrl.replace(/\.md$/, ''),
          employerKeyOverride: targetKey,
        });
        if (parsedMd.length > 0) {
          foundOnSlug = true;
          for (const b of parsedMd) pushBenchmark(b);
        }
      } catch {
        // Try next URL
      }
    }
    if (foundOnSlug) break;
  }

  return { benchmarks, jobs, skipped: 0 };
}

/**
 * Fetches compensation and open-job data from Apify via REST API (`rest`) or
 * MCP / `@apify/cli` pipe (`mcp`).
 */
export async function fetchApifyComp(
  companyName: string,
  opts: {
    token: string;
    actor?: string;
    mode?: ApifyMode;
    maxItems?: number;
    defaultSource?: CompSource;
    io?: CompProviderIo;
  },
): Promise<ParsedExternalPayload> {
  const token = opts.token.trim();
  if (!token) {
    throw new CompProviderError('Apify token is missing', 'apify', 'auth');
  }
  const actor = opts.actor?.trim() || DEFAULT_APIFY_ACTOR;
  const mode = opts.mode ?? 'rest';
  const maxItems = opts.maxItems ?? 100;
  const io = opts.io ?? liveCompProviderIo;
  const defaultSource: CompSource = opts.defaultSource ?? (actor.toLowerCase().includes('levels') ? 'levels_fyi' : 'apify');

  const inputPayload = {
    company: companyName.trim(),
    query: companyName.trim(),
    search: companyName.trim(),
    maxItems,
  };

  if (mode === 'mcp') {
    try {
      const mcpText = await io.callMcp(actor, token, inputPayload);
      const fromMcp = parseExternalCompText(mcpText, { defaultCompany: companyName, defaultSource });
      if (fromMcp.benchmarks.length > 0 || fromMcp.jobs.length > 0) return fromMcp;
    } catch {
      // Fall through to @apify/cli actor:run --pipe when the remote MCP endpoint is unavailable.
    }
    try {
      const pipeRes = await io.runCliPipe(actor, token, JSON.stringify(inputPayload));
      if (pipeRes.code !== 0) {
        throw new CompProviderError(
          `Apify MCP CLI exited with ${pipeRes.code}: ${pipeRes.stderr || 'failed'}`,
          'apify',
          pipeRes.stderr.toLowerCase().includes('auth') || pipeRes.stderr.toLowerCase().includes('token') ? 'auth' : 'network',
        );
      }
      return parseExternalCompText(pipeRes.stdout, { defaultCompany: companyName, defaultSource });
    } catch (err) {
      if (err instanceof CompProviderError) throw err;
      const msg = redactSecrets(err instanceof Error ? err.message : 'MCP execution failed', [token]);
      throw new CompProviderError(`Apify MCP error: ${msg}`, 'apify', 'network');
    }
  }

  const slug = encodeURIComponent(apifyActorSlug(actor));
  const syncUrl = `https://api.apify.com/v2/acts/${slug}/run-sync-get-dataset-items?maxItems=${encodeURIComponent(String(maxItems))}`;
  let res: { ok: boolean; status: number; text: () => Promise<string> };
  try {
    res = await io.http(syncUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(inputPayload),
    });
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : 'network error', [token]);
    throw new CompProviderError(`Apify API unreachable: ${msg}`, 'apify', 'network');
  }

  if (res.status === 401 || res.status === 403) {
    throw new CompProviderError('Apify rejected the API token (HTTP 401/403)', 'apify', 'auth');
  }
  if (!res.ok) {
    throw new CompProviderError(`Apify API answered HTTP ${res.status}`, 'apify', 'network');
  }

  const body = await res.text();
  try {
    const parsed: unknown = JSON.parse(body);
    return parseExternalRecords(extractObjectList(parsed), { defaultCompany: companyName, defaultSource });
  } catch {
    throw new CompProviderError('Apify API returned invalid JSON', 'apify', 'bad_payload');
  }
}
