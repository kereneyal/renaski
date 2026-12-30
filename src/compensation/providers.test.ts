import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CompProviderError,
  apifyActorSlug,
  fetchApifyComp,
  fetchRatelysComp,
  liveCompProviderIo,
  type CompProviderIo,
} from './providers';

function mockIo(overrides: Partial<CompProviderIo> = {}): CompProviderIo {
  return {
    http: overrides.http ?? (async () => ({ ok: true, status: 200, text: async () => '[]' })),
    runCliPipe: overrides.runCliPipe ?? (async () => ({ code: 0, stdout: '[]', stderr: '' })),
    callMcp: overrides.callMcp ?? (async () => '[]'),
  };
}

describe('compensation providers (Ratelys Public API, Apify REST, Apify MCP)', () => {
  it('formats Apify actor slugs and exposes live IO seam', () => {
    assert.equal(apifyActorSlug('example/comp-actor'), 'example~comp-actor');
    assert.equal(typeof liveCompProviderIo.http, 'function');
  });

  it('fetches and parses Ratelys public API data', async () => {
    let calledUrl = '';
    const io = mockIo({
      http: async (url) => {
        calledUrl = url;
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              compensations: [
                {
                  company: 'Vercel',
                  role: 'Senior Frontend Engineer',
                  level: 'L4',
                  location: 'Remote',
                  baseSalary: 205000,
                  rsu: 90000,
                  bonus: 15000,
                  yearsOfExperience: 6,
                },
              ],
            }),
        };
      },
    });

    const res = await fetchRatelysComp('Vercel', { io });
    assert.ok(calledUrl.includes('company=Vercel'));
    assert.equal(res.benchmarks.length, 1);
    assert.equal(res.benchmarks[0]!.companyName, 'Vercel');
    assert.equal(res.benchmarks[0]!.totalComp, 310000);
    assert.equal(res.benchmarks[0]!.source, 'ratelys');
  });

  it('fetches Apify actor dataset via REST API and redacts token on errors', async () => {
    const io = mockIo({
      http: async (url, init) => {
        assert.ok(url.includes('example~comp-actor'));
        const headers = init?.headers as Record<string, string>;
        assert.equal(headers.Authorization, 'Bearer secret_apify_tok');
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify([
              {
                company: 'Anthropic',
                title: 'Research Engineer',
                level: 'L5',
                location: 'San Francisco, CA',
                baseSalary: 300000,
                stockGrantValue: 400000,
                bonus: 50000,
                yearsOfExperience: 7,
              },
            ]),
        };
      },
    });

    const res = await fetchApifyComp('Anthropic', {
      token: 'secret_apify_tok',
      actor: 'example/comp-actor',
      mode: 'rest',
      io,
    });
    assert.equal(res.benchmarks.length, 1);
    assert.equal(res.benchmarks[0]!.totalComp, 750000);
    assert.equal(res.benchmarks[0]!.source, 'apify');

    const failingIo = mockIo({
      http: async () => {
        throw new Error('request failed with secret_apify_tok in url');
      },
    });
    await assert.rejects(
      fetchApifyComp('Anthropic', { token: 'secret_apify_tok', actor: 'example/comp-actor', mode: 'rest', io: failingIo }),
      (err: unknown) => {
        assert.ok(err instanceof CompProviderError);
        assert.ok(!err.message.includes('secret_apify_tok'));
        return true;
      },
    );
  });

  it('fetches Apify actor via MCP server and falls back to @apify/cli --pipe', async () => {
    const mcpIo = mockIo({
      callMcp: async (actor, token, args) => {
        assert.equal(actor, 'example/comp-actor');
        assert.equal(token, 'tok_123');
        assert.equal(args.company, 'Snowflake');
        return JSON.stringify([
          {
            company: 'Snowflake',
            title: 'Senior Database Engineer',
            level: 'IC4',
            location: 'Bellevue, WA',
            baseSalary: 230000,
            rsu: 190000,
            bonus: 30000,
            yoe: 8,
          },
        ]);
      },
    });

    const mcpRes = await fetchApifyComp('Snowflake', {
      token: 'tok_123',
      actor: 'example/comp-actor',
      mode: 'mcp',
      io: mcpIo,
    });
    assert.equal(mcpRes.benchmarks.length, 1);
    assert.equal(mcpRes.benchmarks[0]!.totalComp, 450000);

    const pipeIo = mockIo({
      callMcp: async () => {
        throw new Error('remote mcp unreachable');
      },
      runCliPipe: async (actor, token, inputJson) => {
        assert.equal(actor, 'example/comp-actor');
        assert.equal(token, 'tok_123');
        assert.ok(inputJson.includes('Databricks'));
        return {
          code: 0,
          stdout: JSON.stringify([
            {
              company: 'Databricks',
              title: 'Staff Distributed Systems Engineer',
              level: 'L6',
              location: 'Mountain View, CA',
              baseSalary: 265000,
              stockGrantValue: 280000,
              bonus: 40000,
              yoe: 10,
            },
          ]),
          stderr: '',
        };
      },
    });

    const pipeRes = await fetchApifyComp('Databricks', {
      token: 'tok_123',
      actor: 'example/comp-actor',
      mode: 'mcp',
      io: pipeIo,
    });
    assert.equal(pipeRes.benchmarks.length, 1);
    assert.equal(pipeRes.benchmarks[0]!.totalComp, 585000);
  });
});

describe('compensation providers never read Levels.fyi', () => {
  const refused = (provider: 'ratelys' | 'apify') => (err: unknown) => {
    assert.ok(err instanceof CompProviderError);
    assert.equal(err.provider, provider);
    assert.equal(err.code, 'refused');
    assert.ok(err.refusal);
    return true;
  };
  const untouched = (): { io: CompProviderIo; calls: () => number } => {
    let n = 0;
    const count = async (): Promise<never> => {
      n++;
      throw new Error('no request may be made');
    };
    return { io: { http: count, runCliPipe: count, callMcp: count }, calls: () => n };
  };

  it('asks nothing with the preset public endpoint: that path read Levels.fyi', async () => {
    await assert.rejects(fetchRatelysComp('Riskified'), (err: unknown) => {
      assert.ok(err instanceof CompProviderError);
      assert.equal(err.refusal, 'no-endpoint');
      return true;
    });
  });

  it('refuses a public endpoint on a Levels.fyi host before any request', async () => {
    const probe = untouched();
    for (const baseUrl of ['https://mcp.levels.fyi/', 'https://www.levels.fyi/companies/x/salaries.md']) {
      await assert.rejects(fetchRatelysComp('Riskified', { baseUrl, io: probe.io }), refused('ratelys'));
    }
    assert.equal(probe.calls(), 0);
  });

  it('refuses an Apify actor that reads Levels.fyi, and one not named, before any request', async () => {
    const probe = untouched();
    for (const mode of ['rest', 'mcp'] as const) {
      for (const actor of ['parseforge/levels-fyi-scraper', 'someone/LevelsFyi-salaries', '']) {
        await assert.rejects(fetchApifyComp('Stripe', { token: 't0k3n', actor, mode, io: probe.io }), refused('apify'));
      }
    }
    assert.equal(probe.calls(), 0);
  });

  it('keeps no Levels.fyi address in the providers', () => {
    const source = readFileSync(join(__dirname, 'providers.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(source, /mcp\.levels\.fyi|levels\.fyi\/companies|levels-fyi-scraper/i);
  });
});
