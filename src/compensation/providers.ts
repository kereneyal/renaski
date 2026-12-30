import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { employerKey } from '../employer';
import { redactSecrets } from '../source-keys';
import {
  DEFAULT_RATELYS_URL,
  extractObjectList,
  namesLevelsFyi,
  parseExternalCompText,
  parseExternalRecords,
  type ApifyMode,
  type CompSource,
  type ParsedExternalPayload,
} from './model';

/*
 * External compensation & open-job providers:
 * 1. Ratelys / a custom public JSON endpoint the person sets
 * 2. Apify REST API (v2 Actor run-sync-get-dataset-items / last run dataset)
 * 3. Apify MCP Server & CLI pipe (`https://mcp.apify.com` via MCP Client or
 *    `npx -y @apify/cli actor:run <actor> --pipe`)
 *
 * Nothing here reads Levels.fyi: not its MCP server, not its pages, not an
 * actor that scrapes it (`namesLevelsFyi`). Its terms allow the free MCP for a
 * person's own non-commercial use only and forbid automated access or building
 * a dataset without a written agreement (sections 1(d), 2(b)(c)); a connection
 * that fits them is a separate decision (ADR 1053).
 *
 * All network and process I/O is injectable so tests verify every branch
 * without touching external hosts. Secrets are redacted on every error path.
 */

const PROVIDER_TIMEOUT_MS = 25_000;
const APIFY_MCP_URL = 'https://mcp.apify.com';

/** Why a provider asked nothing: the person's next step differs for each. */
export type CompRefusal = 'no-endpoint' | 'levels-fyi' | 'no-actor';

export class CompProviderError extends Error {
  constructor(
    message: string,
    readonly provider: 'ratelys' | 'apify',
    readonly code: 'auth' | 'network' | 'bad_payload' | 'refused',
    readonly refusal: CompRefusal | null = null,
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

/** Converts `owner/actor-name` to `owner~actor-name` for Apify v2 URLs. */
export function apifyActorSlug(actor: string): string {
  return actor.trim().replace(/\//g, '~');
}

/**
 * Queries the public compensation JSON endpoint the person set. With the
 * preset address and no injected `io` nothing is asked: that path used to read
 * Levels.fyi, and the preset Ratelys address was never called.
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
  if (namesLevelsFyi(baseUrl)) {
    throw new CompProviderError('Levels.fyi is not read by a sync', 'ratelys', 'refused', 'levels-fyi');
  }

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

  throw new CompProviderError(
    'No public compensation endpoint is set: enter one under Providers, or use an import',
    'ratelys',
    'refused',
    'no-endpoint',
  );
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
  const actor = opts.actor?.trim() ?? '';
  if (!actor) throw new CompProviderError('Name an Apify actor under Providers', 'apify', 'refused', 'no-actor');
  if (namesLevelsFyi(actor)) throw new CompProviderError('An actor that reads Levels.fyi is not run', 'apify', 'refused', 'levels-fyi');
  const mode = opts.mode ?? 'rest';
  const maxItems = opts.maxItems ?? 100;
  const io = opts.io ?? liveCompProviderIo;
  const defaultSource: CompSource = opts.defaultSource ?? 'apify';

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
