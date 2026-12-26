import { ADZUNA_MARKETS } from '../fetchers/adzuna';
import { CATALOG, RETIRED } from '../starter-packs/catalog';
import type { SourceDefinition } from './model';

/*
 * The source coverage registry (ADR 1056): the one place that says what a
 * source covers. Nothing here is read off a source's name: a row is listed
 * with what was measured or what the vendor states, and what nobody measured
 * says so (`inferred`, `unknown`).
 *
 * The aggregators' evidence is one reading of each public feed through the
 * project's own fetcher and `location.ts`, 2026-11-07: how many postings were
 * open to Israel, and how many named worldwide.
 *   Remotive 9 of 12 worldwide · We Work Remotely (back-end) 11 of 13 worldwide
 *   RemoteOK 3 of 99 worldwide, 56 just "Remote" · Working Nomads 4 of 32
 *   Jobicy 50 of 200 open, none selectable by Israel · Himalayas `country=IL`
 *   answers 1 377 postings whose restrictions name Israel · 4 Day Week 0 of 75
 *   · HN /jobs 9 postings, none with a place.
 * "Remote" is not "worldwide": a feed earns REMOTE_WORLDWIDE by the postings it
 * carries, and the ones that only look like it stay recommend-only.
 */

const MEASURED = '2026-11-07';
/** The checks the seed recorded when each regional row was added (docs/country-search-plan.md). */
const SEED_CHECKED = '2026-09-03';

type Spec = Omit<SourceDefinition, 'catalogKey' | 'countries' | 'regions'> & { countries?: readonly string[]; regions?: readonly string[] };

function row(atsType: string, atsToken: string, spec: Spec): SourceDefinition {
  return { catalogKey: `${atsType}:${atsToken}`, countries: [], regions: [], ...spec };
}

/** A country's own job board. */
function countryBoard(atsType: string, atsToken: string, countries: readonly string[], install: SourceDefinition['install'], over: Partial<Spec> = {}): SourceDefinition {
  return row(atsType, atsToken, {
    coverage: 'COUNTRIES',
    countries,
    remoteEligible: true,
    queryCapability: 'NONE',
    evidence: 'vendor_declared',
    lastVerifiedAt: SEED_CHECKED,
    activation: 'auto-eligible',
    install,
    ...over,
  });
}

/** One employer's own board, off by default: kept so the vendor's fetcher has a live row (ADR 0040). */
function referenceBoard(atsType: string, atsToken: string, countries: readonly string[], name: string, careerUrl: string, regions: readonly string[] = []): SourceDefinition {
  return row(atsType, atsToken, {
    coverage: 'EMPLOYER_BOARD',
    countries,
    regions,
    remoteEligible: false,
    queryCapability: 'NONE',
    evidence: 'inferred',
    lastVerifiedAt: SEED_CHECKED,
    activation: 'never-auto',
    install: { name, careerUrl, seededActive: false },
  });
}

/** A feed with no place at all to go by. */
function unplaced(atsType: string, atsToken: string, name: string, careerUrl: string, seededActive: boolean, note: string): SourceDefinition {
  return row(atsType, atsToken, {
    coverage: 'UNKNOWN',
    remoteEligible: false,
    queryCapability: 'NONE',
    evidence: 'unknown',
    lastVerifiedAt: null,
    note,
    activation: 'never-auto',
    install: { name, careerUrl, seededActive },
  });
}

const DEFINITIONS: readonly SourceDefinition[] = [
  // Remote boards, each judged by what it carried.
  row('REMOTIVE', 'remotive', {
    coverage: 'REMOTE_WORLDWIDE',
    remoteEligible: true,
    remoteOnly: true,
    queryCapability: 'POST_FILTER_ONLY',
    evidence: 'verified',
    lastVerifiedAt: MEASURED,
    note: '9 of 12 postings named worldwide.',
    activation: 'auto-eligible',
    install: { name: 'Remotive Feed', careerUrl: 'https://remotive.com', seededActive: true },
  }),
  row('WEWORKREMOTELY', 'back-end-programming', {
    coverage: 'REMOTE_WORLDWIDE',
    remoteEligible: true,
    remoteOnly: true,
    queryCapability: 'POST_FILTER_ONLY',
    evidence: 'verified',
    lastVerifiedAt: MEASURED,
    note: '11 of 13 postings named anywhere in the world.',
    activation: 'auto-eligible',
    install: { name: 'WeWorkRemotely · Back-End', careerUrl: 'https://weworkremotely.com/categories/remote-back-end-programming-jobs', seededActive: true },
  }),
  row('WEWORKREMOTELY', 'full-stack-programming', {
    coverage: 'REMOTE_WORLDWIDE',
    remoteEligible: true,
    remoteOnly: true,
    queryCapability: 'POST_FILTER_ONLY',
    evidence: 'inferred',
    lastVerifiedAt: null,
    note: 'Same board as the back-end feed; this category was not measured.',
    activation: 'recommend-only',
    install: { name: 'WeWorkRemotely · Full-Stack', careerUrl: 'https://weworkremotely.com/categories/remote-full-stack-programming-jobs', seededActive: true },
  }),
  row('REMOTEOK', 'remoteok', {
    coverage: 'REMOTE_WORLDWIDE',
    remoteEligible: true,
    remoteOnly: true,
    queryCapability: 'POST_FILTER_ONLY',
    evidence: 'inferred',
    lastVerifiedAt: MEASURED,
    note: '3 of 99 postings named worldwide; most say only "Remote", which is not an eligibility statement.',
    activation: 'recommend-only',
    install: { name: 'RemoteOK Feed', careerUrl: 'https://remoteok.com', seededActive: true },
  }),
  row('WORKINGNOMADS', 'workingnomads', {
    coverage: 'REMOTE_WORLDWIDE',
    remoteEligible: true,
    remoteOnly: true,
    queryCapability: 'POST_FILTER_ONLY',
    evidence: 'inferred',
    lastVerifiedAt: MEASURED,
    note: '4 of 32 postings named global; the rest are bound to time zones or regions.',
    activation: 'recommend-only',
    install: { name: 'Working Nomads', careerUrl: 'https://www.workingnomads.com/jobs', seededActive: true },
  }),

  // Boards that take a place in the request.
  row('HIMALAYAS', 'himalayas', {
    coverage: 'MULTI_MARKET',
    countries: ['IL'],
    remoteEligible: true,
    remoteOnly: true,
    queryCapability: 'HARD_GEO_FILTER',
    evidence: 'verified',
    lastVerifiedAt: MEASURED,
    note: '`country=IL` answered 1 377 postings whose restrictions name Israel. Any ISO country is accepted; only Israel was measured.',
    activation: 'auto-eligible',
    install: { name: 'Himalayas', careerUrl: 'https://himalayas.app/jobs', seededActive: true },
  }),
  row('JOBICY', 'jobicy', {
    coverage: 'MULTI_MARKET',
    countries: ['US', 'CA', 'GB', 'DE', 'PL', 'UA', 'NL', 'ES', 'FR'],
    regions: ['EU', 'EUROPE', 'EMEA', 'LATAM', 'APAC'],
    remoteEligible: true,
    remoteOnly: true,
    queryCapability: 'SOFT_GEO_FILTER',
    evidence: 'vendor_declared',
    lastVerifiedAt: MEASURED,
    note: "The `geo` vocabulary has no Israel, and no silent fall back to the global feed: fetchers/jobicy.ts reads nothing for a place it cannot ask for.",
    activation: 'recommend-only',
    install: { name: 'Jobicy Feed', careerUrl: 'https://jobicy.com', seededActive: true },
  }),
  row('FOURDAYWEEK', 'fourdayweek', {
    coverage: 'WORLDWIDE',
    remoteEligible: true,
    queryCapability: 'SOFT_GEO_FILTER',
    evidence: 'inferred',
    lastVerifiedAt: MEASURED,
    note: '0 of 75 postings were open to Israel. Takes a country by name; what that filter admits was not measured.',
    activation: 'recommend-only',
    install: { name: '4 Day Week', careerUrl: 'https://4dayweek.io', seededActive: true },
  }),

  // A country's own boards.
  countryBoard('SOLIDJOBS', 'solidjobs', ['PL'], { name: 'solid.jobs', careerUrl: 'https://solid.jobs', seededActive: false }),
  countryBoard('DEVITJOBS', 'germantechjobs.de', ['DE'], { name: 'GermanTechJobs', careerUrl: 'https://germantechjobs.de', seededActive: false }),
  countryBoard('DEVITJOBS', 'devitjobs.uk', ['GB'], { name: 'DevITjobs UK', careerUrl: 'https://devitjobs.uk', seededActive: false }),
  countryBoard('DEVITJOBS', 'devitjobs.nl', ['NL'], { name: 'DevITjobs NL', careerUrl: 'https://devitjobs.nl', seededActive: false }),
  countryBoard('LANDINGJOBS', 'landingjobs', ['PT'], { name: 'Landing.jobs', careerUrl: 'https://landing.jobs', seededActive: false }),
  countryBoard('JOBTECH', 'occupation-field=apaJ_2ja_LuF', ['SE'], {
    name: 'JobTech · Data/IT, Sweden',
    careerUrl: 'https://arbetsformedlingen.se/platsbanken/annonser?q=&occupation-field=apaJ_2ja_LuF',
    seededActive: false,
  }),
  countryBoard('ARBEITNOW', 'arbeitnow', ['DE', 'AT', 'CH', 'GB'], { name: 'Arbeitnow Feed', careerUrl: 'https://www.arbeitnow.com', seededActive: false }, { activation: 'recommend-only' }),
  countryBoard('ARBEITNOW', 'visa', ['DE', 'AT', 'CH', 'GB'], { name: 'Arbeitnow · visa sponsorship', careerUrl: 'https://www.arbeitnow.com/?visa_sponsorship=true', seededActive: false }, {
    sponsorshipFocus: true,
    activation: 'recommend-only',
  }),
  countryBoard('DOU', 'category=PHP&remote', ['UA'], { name: 'DOU · PHP, remote', careerUrl: 'https://jobs.dou.ua/vacancies/?category=PHP&remote', seededActive: false }, { activation: 'recommend-only' }),
  countryBoard('DJINNI', 'primary_keyword=PHP&employment=remote&region=UKR', ['UA'], {
    name: 'Djinni · PHP, remote, Ukraine',
    careerUrl: 'https://djinni.co/jobs/?primary_keyword=PHP&employment=remote&region=UKR',
    seededActive: false,
  }, { activation: 'recommend-only' }),

  // Boards that are about a stack, and say nothing about a place.
  unplaced('LARAJOBS_RSS', 'larajobs', 'LaraJobs Feed', 'https://larajobs.com', false, 'A Laravel board; nobody measured where its postings are open.'),
  unplaced('GOLANGPROJECTS', 'golangprojects', 'Golangprojects', 'https://www.golangprojects.com', false, 'A Go board; nobody measured where its postings are open.'),
  unplaced('HN_JOBS', 'hn-jobs', 'HN /jobs Feed', 'https://news.ycombinator.com/jobs', true, '9 postings read, none naming a place.'),

  referenceBoard('RECRUITEE', 'tylko', ['PL'], 'Tylko', 'https://tylko.recruitee.com'),
  referenceBoard('BREEZY', 'softwaremill', ['PL'], 'SoftwareMill', 'https://softwaremill.breezy.hr'),
  referenceBoard('BAMBOOHR', 'freshbooks', ['CA'], 'FreshBooks', 'https://freshbooks.bamboohr.com/careers'),
  referenceBoard('PINPOINT', 'youlend', ['GB'], 'YouLend', 'https://youlend.pinpointhq.com'),
  referenceBoard('PERSONIO', 'holidu', ['DE'], 'Holidu', 'https://holidu.jobs.personio.de'),
  referenceBoard('TEAMTAILOR', 'tibber', ['SE'], 'Tibber', 'https://tibber.teamtailor.com', ['NORDICS']),
];

/** Starter packs (ADR 0040) as sources: one coverage for one curated segment, always previewed by the person first. */
function pack(segment: string, spec: Omit<Spec, 'queryCapability' | 'remoteEligible' | 'activation'> & { remoteEligible?: boolean }): SourceDefinition {
  return { catalogKey: `pack:${segment}`, countries: [], regions: [], queryCapability: 'NONE', remoteEligible: false, activation: 'recommend-only', ...spec };
}

const CATALOG_CHECK = '2026-09-05';
/** The board check of docs/source-catalog/board-check-2026-12-24.md. */
const BOARD_CHECK = '2026-12-24';

export const PACK_DEFINITIONS: Readonly<Record<string, SourceDefinition>> = {
  'php-laravel': pack('php-laravel', { coverage: 'WORLDWIDE', remoteEligible: true, evidence: 'inferred', lastVerifiedAt: CATALOG_CHECK }),
  'js-infra': pack('js-infra', { coverage: 'WORLDWIDE', remoteEligible: true, evidence: 'inferred', lastVerifiedAt: CATALOG_CHECK }),
  'js-product': pack('js-product', { coverage: 'WORLDWIDE', remoteEligible: true, evidence: 'inferred', lastVerifiedAt: CATALOG_CHECK }),
  'remote-first': pack('remote-first', { coverage: 'REMOTE_WORLDWIDE', remoteEligible: true, remoteOnly: true, evidence: 'vendor_declared', lastVerifiedAt: CATALOG_CHECK }),
  'ua-friendly': pack('ua-friendly', { coverage: 'COUNTRIES', countries: ['UA'], remoteEligible: true, evidence: 'vendor_declared', lastVerifiedAt: CATALOG_CHECK }),
  'us-product': pack('us-product', {
    coverage: 'COUNTRIES',
    countries: ['US'],
    evidence: 'verified',
    lastVerifiedAt: BOARD_CHECK,
    note: 'Read through each public ATS API on 2026-12-24 (scripts/board-check-once.ts): 88 of 90 boards were named for the company and listed roles in the United States. Wikimedia listed none placed there; Scribd\'s postings did not name it.',
  }),
  'eu-product': pack('eu-product', { coverage: 'REGIONS', regions: ['EUROPE'], evidence: 'vendor_declared', lastVerifiedAt: CATALOG_CHECK }),
  'il-product': pack('il-product', {
    coverage: 'COUNTRIES',
    countries: ['IL'],
    evidence: 'verified',
    lastVerifiedAt: MEASURED,
    note: 'Each board was read through its public ATS API and listed roles in Israel.',
  }),
};

const byKey = new Map(DEFINITIONS.map((d) => [d.catalogKey, d]));
// A board retired from the catalog still names its pack: a row added from it
// keeps the definition it had, and nothing about it is switched by the removal.
const packCompanies = new Map([...RETIRED, ...CATALOG.companies].map((c) => [`${c.atsType}:${c.atsToken}`, c.segment]));

/** What a type holds when the person brings it: nothing here can speak for it. */
const USER_TYPES: ReadonlySet<string> = new Set(['FEED', 'CAREER_PAGE', 'BROWSER_PAGE', 'FOLDER', 'IMPORT', 'MANUAL']);

/** One row, one employer. */
const EMPLOYER_TYPES: ReadonlySet<string> = new Set([
  'GREENHOUSE', 'LEVER', 'ASHBY', 'WORKABLE', 'SMARTRECRUITERS', 'RECRUITEE', 'BREEZY', 'BAMBOOHR', 'PINPOINT', 'RIPPLING', 'PERSONIO', 'TEAMTAILOR',
]);

/** Every token of these feeds is one country, whatever the query says. */
const FAMILY_COUNTRY: Readonly<Record<string, string>> = { DOU: 'UA', FRANCETRAVAIL: 'FR', JOBTECH: 'SE' };

export function catalogKeyOf(atsType: string, atsToken: string): string {
  return `${atsType}:${atsToken}`;
}

function bare(catalogKey: string, coverage: 'UNKNOWN' | 'USER_SUPPLIED' | 'EMPLOYER_BOARD', note?: string): SourceDefinition {
  return {
    catalogKey,
    coverage,
    countries: [],
    regions: [],
    remoteEligible: false,
    queryCapability: 'NONE',
    evidence: 'unknown',
    lastVerifiedAt: null,
    activation: 'never-auto',
    ...(note !== undefined && { note }),
  };
}

function djinniCountry(token: string): string | null {
  const region = new URLSearchParams(token).get('region');
  return region === 'UKR' ? 'UA' : null;
}

/**
 * What is known of one row, by its type and token: the same adapter is another
 * market under another token. An unknown row is `UNKNOWN` and stays so: a name
 * is never read for a place.
 */
export function definitionFor(atsType: string, atsToken: string): SourceDefinition {
  const key = catalogKeyOf(atsType, atsToken);
  const listed = byKey.get(key);
  if (listed) return listed;
  if (USER_TYPES.has(atsType)) return bare(key, 'USER_SUPPLIED');

  const segment = packCompanies.get(key);
  if (segment !== undefined) {
    const coverage = PACK_DEFINITIONS[segment];
    if (coverage) return { ...coverage, catalogKey: key, coverage: coverage.coverage === 'COUNTRIES' || coverage.coverage === 'REGIONS' ? 'EMPLOYER_BOARD' : coverage.coverage };
  }

  const country = atsType === 'ADZUNA' ? (ADZUNA_MARKETS[atsToken]?.country ?? null) : atsType === 'DJINNI' ? djinniCountry(atsToken) : (FAMILY_COUNTRY[atsType] ?? null);
  if (country !== null) {
    const keyed = atsType === 'ADZUNA' || atsType === 'FRANCETRAVAIL';
    return {
      catalogKey: key,
      coverage: 'COUNTRIES',
      countries: [country],
      regions: [],
      remoteEligible: true,
      queryCapability: keyed ? 'HARD_GEO_FILTER' : 'NONE',
      evidence: 'vendor_declared',
      lastVerifiedAt: SEED_CHECKED,
      activation: 'recommend-only',
      ...(keyed && { keyed: true as const }),
    };
  }
  if (EMPLOYER_TYPES.has(atsType)) return bare(key, 'EMPLOYER_BOARD', 'One employer; where it hires was not recorded.');
  return bare(key, 'UNKNOWN');
}

/** The rows this install can create from the catalog alone, in catalog order. */
export function installableDefinitions(): readonly SourceDefinition[] {
  return DEFINITIONS.filter((d) => d.install !== undefined);
}

/** The row a seed of an older version wrote, or null: the proof a row is the system's. */
export function seededDefinition(atsType: string, atsToken: string): SourceDefinition | null {
  const d = byKey.get(catalogKeyOf(atsType, atsToken));
  return d?.install?.seededActive === undefined ? null : d;
}

/** A row from a starter pack, known by its pinned board and nothing softer. */
export function isPackBoard(atsType: string, atsToken: string): boolean {
  return packCompanies.has(catalogKeyOf(atsType, atsToken));
}

/** A row whose whole content the person brought. */
export function isUserType(atsType: string): boolean {
  return USER_TYPES.has(atsType);
}
