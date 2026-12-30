/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import {
  APIFY_MODES,
  defaultCompSyncConfig,
  parseExternalCompText,
  parseMoneyValue,
  type ApifyMode,
} from '../../compensation/model';
import {
  compCompanies,
  countInferredLevelsFyi,
  countLevelsFyiRows,
  createManualBenchmark,
  deleteCompBenchmark,
  getApifyToken,
  getCompanyCompSummary,
  getCompSyncConfig,
  ingestExternalJobs,
  listCompBenchmarks,
  saveCompBenchmarks,
  setApifyToken,
  setCompSyncConfig,
  syncCompanyCompensation,
} from '../../compensation/store';
import { employerKey } from '../../employer';
import { formatNumber } from '../../i18n/format';
import { t } from '../../i18n/t';
import { clearFlashCookie, flashRedirect, parseFlashCookie } from '../flash';
import { CompensationPage } from '../pages/compensation';
import { idParam } from '../params';

export const compensationRoute = new Hono();

const flashOf = (c: { req: { header: (n: string) => string | undefined } }) =>
  parseFlashCookie(c.req.header('cookie'));

function strField(form: Record<string, string | File | (string | File)[]>, key: string): string {
  const v = form[key];
  return typeof v === 'string' ? v.trim() : '';
}

function safeReturnTo(raw: string): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return null;
  return raw;
}

compensationRoute.get('/compensation', async (c) => {
  const rawCompany = (c.req.query('company') ?? '').trim();
  const selectedCompany = rawCompany ? employerKey(rawCompany) || rawCompany.toLowerCase() : null;
  const searchQuery = (c.req.query('q') ?? '').trim();

  const [items, companies, summary, config, tokenInfo, levelsFyiRows, inferred] = await Promise.all([
    listCompBenchmarks({
      employerKey: selectedCompany ?? undefined,
      q: searchQuery || undefined,
      limit: 200,
    }),
    compCompanies(),
    selectedCompany ? getCompanyCompSummary(selectedCompany) : Promise.resolve(null),
    getCompSyncConfig(),
    getApifyToken(),
    countLevelsFyiRows(),
    countInferredLevelsFyi(),
  ]);

  return c.html(
    <CompensationPage
      items={items}
      companies={companies}
      selectedCompany={selectedCompany}
      searchQuery={searchQuery}
      summary={summary}
      config={config}
      tokenOrigin={tokenInfo.origin}
      levelsFyiRows={levelsFyiRows}
      inferredLevelsFyi={inferred}
      flash={flashOf(c)}
    />,
    200,
    { 'Set-Cookie': clearFlashCookie() },
  );
});

compensationRoute.post('/compensation/sync', async (c) => {
  const form = await c.req.parseBody();
  const companyName = strField(form, 'companyName');
  const returnTo = safeReturnTo(strField(form, 'returnTo'));
  if (!companyName) {
    return flashRedirect(returnTo ?? '/compensation', 'err', t('http.malformedBody'));
  }

  const res = await syncCompanyCompensation(companyName, { actor: 'user' });
  const key = employerKey(companyName) || companyName.toLowerCase();
  const dest = returnTo ?? `/compensation?company=${encodeURIComponent(key)}`;

  const nothingSaved = res.benchmarksAdded === 0 && res.benchmarksUpdated === 0 && res.jobsImported === 0;
  // A provider that asked nothing says why, and what to do, on its own.
  if (nothingSaved && res.errors.length === 0 && res.refusals.length > 0) {
    return flashRedirect(dest, 'err', res.refusals.join(' '));
  }
  res.errors.push(...res.refusals);

  if (res.errors.length > 0 && res.benchmarksAdded === 0 && res.benchmarksUpdated === 0 && res.jobsImported === 0) {
    return flashRedirect(
      dest,
      'err',
      t('comp.sync.doneWithError', {
        company: companyName,
        added: formatNumber(res.benchmarksAdded),
        jobs: formatNumber(res.jobsImported),
        error: res.errors.join('; '),
      }),
    );
  }

  return flashRedirect(
    dest,
    'ok',
    res.errors.length > 0
      ? t('comp.sync.doneWithError', {
          company: companyName,
          added: formatNumber(res.benchmarksAdded + res.benchmarksUpdated),
          jobs: formatNumber(res.jobsImported),
          error: res.errors.join('; '),
        })
      : t('comp.sync.done', {
          company: companyName,
          added: formatNumber(res.benchmarksAdded),
          updated: formatNumber(res.benchmarksUpdated),
          jobs: formatNumber(res.jobsImported),
        }),
  );
});

compensationRoute.post('/compensation/import', async (c) => {
  const form = await c.req.parseBody();
  const payload = strField(form, 'payload');
  const defaultCompany = strField(form, 'defaultCompany');
  const config = await getCompSyncConfig();
  const parsed = parseExternalCompText(payload, {
    defaultCompany: defaultCompany || undefined,
    defaultSource: 'import',
  });
  const saved = await saveCompBenchmarks(parsed.benchmarks, 'user');
  const jobsImported = config.importJobs ? await ingestExternalJobs(parsed.jobs) : 0;
  const dest = defaultCompany
    ? `/compensation?company=${encodeURIComponent(employerKey(defaultCompany) || defaultCompany.toLowerCase())}`
    : '/compensation';
  return flashRedirect(
    dest,
    'ok',
    t('comp.import.done', {
      added: formatNumber(saved.added),
      updated: formatNumber(saved.updated),
      jobs: formatNumber(jobsImported),
    }),
  );
});

compensationRoute.post('/compensation/manual', async (c) => {
  const form = await c.req.parseBody();
  const companyName = strField(form, 'companyName');
  const roleTitle = strField(form, 'roleTitle');
  const level = strField(form, 'level') || null;
  const location = strField(form, 'location') || null;
  const baseSalary = parseMoneyValue(strField(form, 'baseSalary'));
  const stockAnnual = parseMoneyValue(strField(form, 'stockAnnual')) ?? 0;
  const bonusAnnual = parseMoneyValue(strField(form, 'bonusAnnual')) ?? 0;
  const rawYoe = Number(strField(form, 'yearsExperience'));
  const yearsExperience = strField(form, 'yearsExperience') && Number.isFinite(rawYoe) && rawYoe >= 0 ? rawYoe : null;

  if (!companyName || !roleTitle || !baseSalary || baseSalary <= 0) {
    return flashRedirect('/compensation', 'err', t('http.malformedBody'));
  }

  const created = await createManualBenchmark({
    companyName,
    roleTitle,
    level,
    location,
    yearsExperience,
    yearsAtCompany: null,
    currency: 'USD',
    baseSalary,
    stockAnnual,
    bonusAnnual,
    totalComp: baseSalary + stockAnnual + bonusAnnual,
    source: 'manual',
    sourceUrl: null,
  });

  if (!created) {
    return flashRedirect('/compensation', 'err', t('http.malformedBody'));
  }

  return flashRedirect(
    `/compensation?company=${encodeURIComponent(created.employerKey)}`,
    'ok',
    t('comp.manual.saved'),
  );
});

compensationRoute.post('/compensation/settings', async (c) => {
  const form = await c.req.parseBody();
  const defaults = defaultCompSyncConfig();
  const rawMode = strField(form, 'apifyMode');
  const apifyMode: ApifyMode = (APIFY_MODES as readonly string[]).includes(rawMode)
    ? (rawMode as ApifyMode)
    : defaults.apifyMode;
  const rawMax = Number.parseInt(strField(form, 'maxItemsPerSync'), 10);
  const maxItemsPerSync = Number.isFinite(rawMax) && rawMax >= 1 && rawMax <= 500 ? rawMax : defaults.maxItemsPerSync;

  await setCompSyncConfig({
    autoSync: strField(form, 'autoSync') === '1',
    ratelysEnabled: strField(form, 'ratelysEnabled') === '1',
    ratelysUrl: strField(form, 'ratelysUrl') || defaults.ratelysUrl,
    apifyEnabled: strField(form, 'apifyEnabled') === '1',
    apifyMode,
    apifyActor: strField(form, 'apifyActor') || defaults.apifyActor,
    importJobs: strField(form, 'importJobs') === '1',
    hideLevelsFyi: strField(form, 'hideLevelsFyi') === '1',
    hideInferredLevelsFyi: strField(form, 'hideInferredLevelsFyi') === '1',
    maxItemsPerSync,
  });

  const apifyToken = strField(form, 'apifyToken');
  if (apifyToken.length > 0) {
    await setApifyToken(apifyToken);
  }

  return flashRedirect('/compensation', 'ok', t('comp.settings.saved'));
});

compensationRoute.post('/compensation/:id/delete', async (c) => {
  const id = idParam(c.req.param('id'));
  if (Number.isNaN(id)) return c.notFound();
  await deleteCompBenchmark(id);
  return flashRedirect('/compensation', 'ok', t('comp.deleted'));
});
