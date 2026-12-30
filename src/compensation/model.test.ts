import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMP_SOURCES,
  APIFY_MODES,
  DEFAULT_APIFY_ACTOR,
  DEFAULT_RATELYS_URL,
  CompSyncConfigSchema,
  defaultCompSyncConfig,
  parseCompSyncConfig,
  mcpConfigSnippet,
  CompBenchmarkFieldsSchema,
  compDedupKey,
  prepareCompBenchmark,
  parseMoneyValue,
  inferCompSource,
  parseExternalRecords,
  parseExternalCompText,
  extractObjectList,
  parseLevelsMarkdown,
  namesLevelsFyi,
  isLevelsFyiRow,
  withoutLevelsFyi,
  inferredLevelsFyiRows,
  inferredLevelsFyiJobs,
  LEVELS_FYI_SYNC_ENDED,
  percentile,
  summarizeCompanyComp,
  compareOfferToMarket,
} from './model';

describe('compensation model & normalization', () => {
  it('validates and defaults CompSyncConfig and generates MCP config snippet', () => {
    assert.ok(COMP_SOURCES.includes('ratelys'));
    assert.ok(APIFY_MODES.includes('mcp'));
    const cfg = defaultCompSyncConfig();
    assert.equal(cfg.apifyActor, DEFAULT_APIFY_ACTOR);
    assert.equal(cfg.ratelysUrl, DEFAULT_RATELYS_URL);
    assert.equal(cfg.ratelysEnabled, true);
    assert.equal(cfg.apifyEnabled, false);
    assert.equal(cfg.hideLevelsFyi, true);
    assert.equal(parseCompSyncConfig({ hideLevelsFyi: false }).hideLevelsFyi, false);
    assert.equal(cfg.hideInferredLevelsFyi, true);
    assert.equal(parseCompSyncConfig({ hideInferredLevelsFyi: false }).hideInferredLevelsFyi, false);

    const parsed = parseCompSyncConfig({
      autoSync: true,
      apifyEnabled: true,
      apifyMode: 'mcp',
      apifyActor: 'example/comp-actor',
      maxItemsPerSync: 50,
    });
    assert.equal(parsed.autoSync, true);
    assert.equal(parsed.apifyMode, 'mcp');
    assert.equal(parsed.maxItemsPerSync, 50);
    assert.ok(CompSyncConfigSchema.safeParse(parsed).success);

    assert.equal(parsed.apifyActor, 'example/comp-actor');
    const snippet = mcpConfigSnippet('example/comp-actor');
    assert.ok(snippet?.includes('example/comp-actor'));
    assert.ok(snippet?.includes('APIFY_TOKEN'));
    assert.equal(mcpConfigSnippet(''), null);
    assert.equal(mcpConfigSnippet('parseforge/levels-fyi-scraper'), null);
  });

  it('parses money values and prepares compensation benchmarks with deduplication keys', () => {
    assert.equal(parseMoneyValue(185000), 185000);
    assert.equal(parseMoneyValue('$210,000'), 210000);
    assert.equal(parseMoneyValue('185k'), 185000);
    assert.equal(parseMoneyValue(''), null);

    assert.equal(inferCompSource('https://www.levels.fyi/companies/stripe/salaries', null, 'import'), 'levels_fyi');
    assert.equal(inferCompSource('https://ratelys.com/c/stripe', null, 'import'), 'ratelys');
    assert.equal(inferCompSource('https://www.glassdoor.com/Salary/Stripe', null, 'import'), 'glassdoor');
    assert.equal(inferCompSource('https://www.linkedin.com/jobs/view/123', null, 'import'), 'linkedin');

    const raw = {
      companyName: 'Stripe, Inc.',
      roleTitle: 'Senior Software Engineer',
      level: 'L4',
      location: 'San Francisco, CA',
      yearsExperience: 6,
      yearsAtCompany: 2,
      currency: 'USD',
      baseSalary: 215000,
      stockAnnual: 140000,
      bonusAnnual: 30000,
      source: 'levels_fyi' as const,
      sourceUrl: 'https://www.levels.fyi/companies/stripe/salaries',
    };
    assert.ok(CompBenchmarkFieldsSchema.safeParse(raw).success);
    const prepared = prepareCompBenchmark(raw);
    assert.ok(prepared);
    assert.equal(prepared.employerKey, 'stripe');
    assert.equal(prepared.totalComp, 385000);
    assert.equal(prepared.totalCompUsd, 385000);
    assert.equal(
      prepared.dedupKey,
      compDedupKey({
        employerKey: 'stripe',
        roleTitle: 'Senior Software Engineer',
        level: 'L4',
        location: 'San Francisco, CA',
        currency: 'USD',
        baseSalary: 215000,
        stockAnnual: 140000,
        bonusAnnual: 30000,
        source: 'levels_fyi',
      }),
    );
  });

  it('extracts both compensation benchmarks and open jobs from Apify / Ratelys / CSV payloads', () => {
    const payload = {
      items: [
        {
          company: 'Datadog',
          title: 'Staff Software Engineer',
          level: 'L5',
          location: 'New York, NY',
          baseSalary: '$240,000',
          stockGrantValue: '$180,000',
          bonus: '$35,000',
          yearsOfExperience: 9,
          yearsAtCompany: 3,
          url: 'https://www.levels.fyi/companies/datadog/salaries/software-engineer',
        },
        {
          company: 'Datadog',
          title: 'Principal Systems Engineer',
          level: 'L6',
          location: 'Remote',
          baseSalary: 270000,
          rsu: 220000,
          bonus: 45000,
          yoe: 12,
          description: 'Build distributed tracing systems at scale in Go and Rust.',
          url: 'https://careers.datadoghq.com/detail/12345',
        },
      ],
    };

    const list = extractObjectList(payload);
    assert.equal(list.length, 2);

    const parsed = parseExternalRecords(list, { defaultSource: 'apify' });
    assert.equal(parsed.benchmarks.length, 2);
    assert.equal(parsed.jobs.length, 1);
    assert.equal(parsed.benchmarks[0]!.totalComp, 455000);
    assert.equal(parsed.benchmarks[0]!.source, 'levels_fyi');
    assert.equal(parsed.jobs[0]!.title, 'Principal Systems Engineer');
    assert.ok(parsed.jobs[0]!.description.includes('Annual Equity / RSUs: USD 220,000/yr'));

    const csv = [
      'company,title,level,location,baseSalary,rsu,bonus,yoe',
      'Linear,Product Engineer,Senior,Remote,200000,80000,20000,7',
    ].join('\n');
    const fromCsv = parseExternalCompText(csv);
    assert.equal(fromCsv.benchmarks.length, 1);
    assert.equal(fromCsv.benchmarks[0]!.employerKey, 'linear');
    assert.equal(fromCsv.benchmarks[0]!.totalComp, 300000);
  });

  it('summarizes company benchmarks and compares an offer against market medians', async () => {
    assert.equal(percentile([100, 200, 300], 0.5), 200);
    const now = new Date();
    const summary = summarizeCompanyComp([
      {
        id: 1,
        employerKey: 'stripe',
        companyName: 'Stripe',
        roleTitle: 'Senior Engineer',
        level: 'L4',
        location: 'US',
        yearsExperience: 6,
        yearsAtCompany: 2,
        currency: 'USD',
        baseSalary: 200000,
        stockAnnual: 100000,
        bonusAnnual: 25000,
        totalComp: 325000,
        totalCompUsd: 325000,
        source: 'levels_fyi',
        sourceUrl: null,
        recordedAt: now,
      },
      {
        id: 2,
        employerKey: 'stripe',
        companyName: 'Stripe',
        roleTitle: 'Staff Engineer',
        level: 'L5',
        location: 'US',
        yearsExperience: 9,
        yearsAtCompany: 4,
        currency: 'USD',
        baseSalary: 240000,
        stockAnnual: 180000,
        bonusAnnual: 35000,
        totalComp: 455000,
        totalCompUsd: 455000,
        source: 'ratelys',
        sourceUrl: null,
        recordedAt: now,
      },
    ]);
    assert.ok(summary);
    assert.equal(summary.count, 2);
    assert.equal(summary.medianBaseUsd, 220000);
    assert.equal(summary.medianStockUsd, 140000);
    assert.equal(summary.medianBonusUsd, 30000);
    assert.equal(summary.medianTotalUsd, 390000);
    assert.equal(summary.levels.length, 2);

    const cmp = compareOfferToMarket(242000, summary);
    assert.ok(cmp);
    assert.equal(cmp.cashVsMedianBasePct, 10);
  });

  it('parses Levels.fyi markdown tables the person imports', () => {
    const md = [
      '# Levels.fyi – Riskified Software Engineer Salaries',
      '### Compensation Components',
      '- Base: $152,000',
      '- Stock: $12,000',
      '- Bonus: $10,000',
      '### Levels Breakdown',
      '| Level | Median Total Compensation |',
      '|---|---|',
      '| L2 | $106,000 |',
      '| L4 | $174,000 |',
      '### Job Families',
      '| Rank | Job Family | Median Total Compensation |',
      '|---|---|---|',
      '| 1 | Product Manager | $170,127 |',
    ].join('\n');

    const parsed = parseLevelsMarkdown(md, {
      defaultCompany: 'Riskified',
      employerKeyOverride: 'reskify',
      sourceUrl: 'https://www.levels.fyi/companies/riskified/salaries/software-engineer',
    });
    assert.equal(parsed.length, 3);
    assert.equal(parsed[0]!.employerKey, 'reskify');
    assert.equal(parsed[0]!.companyName, 'Riskified');
    assert.equal(parsed[1]!.level, 'L4');
    assert.equal(parsed[1]!.baseSalary, 152000);
    assert.equal(parsed[1]!.stockAnnual, 12000);
    assert.equal(parsed[1]!.bonusAnnual, 10000);
    assert.equal(parsed[1]!.totalComp, 174000);
  });

  it('names Levels.fyi in an actor, an address or a name', () => {
    for (const text of ['parseforge/levels-fyi-scraper', 'https://mcp.levels.fyi/', 'https://www.levels.fyi/companies/x', 'Levels.fyi', 'levelsfyi']) {
      assert.equal(namesLevelsFyi(text), true, text);
    }
    for (const text of ['example/comp-actor', 'https://api.ratelys.com/v1', 'Senior levels', null, '']) {
      assert.equal(namesLevelsFyi(text), false, String(text));
    }
  });

  it('a stored Levels.fyi actor or endpoint reads as none', () => {
    const cfg = parseCompSyncConfig({ apifyActor: 'parseforge/levels-fyi-scraper', ratelysUrl: 'https://mcp.levels.fyi/' });
    assert.equal(cfg.apifyActor, '');
    assert.equal(cfg.ratelysUrl, DEFAULT_RATELYS_URL);
  });

  it('leaves out what a provider relays from Levels.fyi, and keeps the rest', () => {
    const relayed = parseExternalRecords(
      [
        { company: 'Stripe', title: 'Engineer', baseSalary: 200000, source: 'levels.fyi' },
        { company: 'Stripe', title: 'Engineer', baseSalary: 210000, url: 'https://www.levels.fyi/companies/stripe/salaries' },
        { company: 'Stripe', title: 'Engineer', baseSalary: 190000, source: 'glassdoor' },
      ],
      { defaultCompany: 'Stripe', defaultSource: 'apify' },
    );
    const kept = withoutLevelsFyi(relayed);
    assert.equal(kept.payload.benchmarks.length, 1);
    assert.equal(kept.payload.benchmarks[0]!.source, 'glassdoor');
    assert.equal(kept.dropped, relayed.benchmarks.length + relayed.jobs.length - 1);
  });

  it('a stored row is Levels.fyi by its label or its address, and only then', () => {
    assert.equal(isLevelsFyiRow({ source: 'levels_fyi', sourceUrl: null }), true);
    assert.equal(isLevelsFyiRow({ source: 'linkedin', sourceUrl: 'https://www.levels.fyi/companies/x/salaries' }), true);
    assert.equal(isLevelsFyiRow({ source: 'linkedin', sourceUrl: 'https://www.linkedin.com/jobs/view/1' }), false);
    assert.equal(isLevelsFyiRow({ source: 'manual', sourceUrl: null }), false);
  });
});

describe('what Sync saved while it read Levels.fyi (an inference)', () => {
  it('names LinkedIn-labelled rows and comp-sync jobs from before the cut-off, nothing else', () => {
    assert.equal(LEVELS_FYI_SYNC_ENDED.toISOString(), '2026-12-31T00:00:00.000Z');
    assert.deepEqual(inferredLevelsFyiRows(), { source: 'linkedin', createdAt: { lt: LEVELS_FYI_SYNC_ENDED } });
    assert.deepEqual(inferredLevelsFyiJobs(), {
      company: { atsType: 'IMPORT', atsToken: 'comp-sync' },
      fetchedAt: { lt: LEVELS_FYI_SYNC_ENDED },
    });
  });
});
