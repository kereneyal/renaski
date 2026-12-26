import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../http';
import { classifyFetchError } from '../fetchers/source-health';
import {
  COMEET_PILOT_ALLOWLIST,
  ComeetDisabledError,
  fetchComeetDiscovery,
  isComeetAllowed,
  isComeetPilotBoard,
  mapComeetPositionToCandidate,
  parseComeetBoardToken,
} from './comeet';
import {
  ashbyDiscoveryAdapter,
  greenhouseDiscoveryAdapter,
  leverDiscoveryAdapter,
  recruiteeDiscoveryAdapter,
  resolveDiscoveryAdapter,
  smartRecruitersDiscoveryAdapter,
} from './adapter';
import { normalizeDiscoveryCandidate } from './normalize';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Comeet adapter & feature-flag kill switch', () => {
  it('validates Comeet public widget board tokens (uid::token)', () => {
    assert.deepEqual(parseComeetBoardToken('15.007::2131910155A2112E151B19152B1037'), {
      uid: '15.007',
      token: '2131910155A2112E151B19152B1037',
    });
    assert.equal(parseComeetBoardToken('invalid-token'), null);
    assert.equal(parseComeetBoardToken('15.007::short'), null);
  });

  it('remains disabled by default and blocks network calls when comeetEnabled is false or COMEET is in disabledSources', async () => {
    assert.equal(isComeetAllowed({ comeetEnabled: false }), false);
    assert.equal(isComeetAllowed({ comeetEnabled: true, disabledSources: ['COMEET'] }), false);
    assert.equal(isComeetAllowed({ comeetEnabled: true, disabledSources: [] }), true);

    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return mockJsonResponse([]);
    };

    await assert.rejects(
      () =>
        fetchComeetDiscovery(
          { companyId: 901, companyName: 'TestComeet', boardToken: '15.007::2131910155A2112E151B19152B1037' },
          { comeetEnabled: false },
        ),
      ComeetDisabledError,
    );
    assert.equal(fetchCalled, false, 'must not make any network request when disabled');

    // Resolver returns null for Comeet when comeetEnabled is false, while Greenhouse still resolves normally
    assert.equal(
      resolveDiscoveryAdapter(
        {
          companyId: 901,
          companyName: 'TestComeet',
          atsType: 'CAREER_PAGE',
          atsToken: '15.007::2131910155A2112E151B19152B1037',
          provider: 'COMEET',
        },
        { comeetEnabled: false },
      ),
      null,
    );
    assert.equal(
      resolveDiscoveryAdapter(
        { companyId: 1, companyName: 'Wiz', atsType: 'GREENHOUSE', atsToken: 'wiz' },
        { comeetEnabled: false },
      )?.provider,
      'GREENHOUSE',
    );
  });

  it('maps Comeet position fixture when explicitly enabled and rejects schema drift', async () => {
    globalThis.fetch = async () =>
      mockJsonResponse([
        {
          uid: 'A1.B2C',
          name: 'Director of Product Management',
          department: 'Product',
          employment_type: 'Full-time',
          experience_level: 'Director',
          workplace_type: 'Hybrid',
          location: {
            name: 'Tel Aviv',
            city: 'Tel Aviv',
            country: 'IL',
            is_remote: false,
          },
          url_comeet_hosted_page: 'https://www.comeet.com/jobs/example/15.007/director-of-product/A1.B2C',
          url_active_page: 'https://example.com/careers/director-of-product-A1.B2C',
          time_updated: '2026-11-15T10:00:00Z',
          details: [
            { name: 'Description', value: '<p>Lead our core platform product strategy.</p>', order: 1 },
            { name: 'Requirements', value: '<ul><li>7+ years PM leadership</li></ul>', order: 2 },
          ],
        },
      ]);

    const res = await fetchComeetDiscovery(
      { companyId: 902, companyName: 'ExampleCorp', boardToken: '15.007::2131910155A2112E151B19152B1037' },
      { comeetEnabled: true, allowUnlistedForTest: true, minIntervalMs: 0 },
    );
    assert.equal(res.candidates.length, 1);
    const norm = normalizeDiscoveryCandidate(res.candidates[0]!);
    assert.equal(norm.externalId, 'comeet:A1.B2C');
    assert.equal(norm.title, 'Director of Product Management');
    assert.deepEqual(norm.countries, ['IL']);
    assert.equal(norm.city, 'Tel Aviv');
    assert.equal(norm.workplace, 'HYBRID');
    assert.equal(norm.department, 'Product');
    assert.equal(norm.seniority, 'Director');
    assert.equal(norm.employmentType, 'Full-time');
    assert.match(norm.descriptionText, /Lead our core platform product strategy/);
    assert.equal(norm.postedAtKnown, true);

    // Schema drift test
    globalThis.fetch = async () => mockJsonResponse({ wrong: 'shape' });
    await assert.rejects(
      () =>
        fetchComeetDiscovery(
          { companyId: 903, companyName: 'ExampleCorp', boardToken: '15.007::2131910155A2112E151B19152B1037' },
          { comeetEnabled: true, allowUnlistedForTest: true, minIntervalMs: 0 },
        ),
      /Comeet schema invalid/,
    );
  });

  it('enforces Comeet pilot allowlist and rejects non-pilot boards even when comeetEnabled is true', async () => {
    assert.equal(COMEET_PILOT_ALLOWLIST.length, 12);
    const pilot = COMEET_PILOT_ALLOWLIST[0]!;
    assert.equal(isComeetPilotBoard(pilot.boardToken), true);
    assert.equal(isComeetAllowed({ comeetEnabled: true }, pilot.boardToken), true);

    const unlistedToken = '15.007::2131910155A2112E151B19152B1037';
    assert.equal(isComeetPilotBoard(unlistedToken), false);
    assert.equal(isComeetAllowed({ comeetEnabled: true }, unlistedToken), false);

    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return mockJsonResponse([]);
    };

    await assert.rejects(
      () =>
        fetchComeetDiscovery(
          { companyId: 904, companyName: 'UnlistedCo', boardToken: unlistedToken },
          { comeetEnabled: true },
        ),
      ComeetDisabledError,
    );
    assert.equal(fetchCalls, 0);

    // Pilot board succeeds and respects rate limiting
    const out = await fetchComeetDiscovery(
      { companyId: 905, companyName: pilot.name, boardToken: pilot.boardToken },
      { comeetEnabled: true, minIntervalMs: 10 },
    );
    assert.equal(out.candidates.length, 0);
    assert.equal(fetchCalls, 1);
  });

  it('returns null when a Comeet position has no public URL', () => {
    const mapped = mapComeetPositionToCandidate(
      {
        uid: 'X1',
        name: 'VP Product',
        location: { name: 'Tel Aviv', country: 'IL' },
        url_active_page: null,
        url_comeet_hosted_page: null,
      },
      { companyId: 1, companyName: 'Co', boardToken: '15.007::2131910155A2112E151B19152B1037' },
    );
    assert.equal(mapped, null);
  });
});

describe('Greenhouse, Lever, Ashby, SmartRecruiters, and Recruitee contract tests', () => {
  it('Greenhouse: separates primary location.name from secondary offices[] so multi-office foreign roles never leak into Israel', async () => {
    globalThis.fetch = async () =>
      mockJsonResponse({
        jobs: [
          {
            id: 5001,
            title: 'VP of Product',
            location: { name: 'Paris, France' },
            offices: [
              { name: 'Paris', location: 'Paris, France' },
              { name: 'Tel Aviv R&D', location: 'Tel Aviv, Israel' },
            ],
            departments: [{ name: 'Product' }],
            content: '<p>Lead European product vision.</p>',
            absolute_url: 'https://boards.greenhouse.io/acme/jobs/5001',
            updated_at: '2026-11-20T08:00:00Z',
          },
        ],
        meta: { total: 1 },
      });

    const out = await greenhouseDiscoveryAdapter.fetchCandidates(
      { companyId: 101, companyName: 'Acme', atsType: 'GREENHOUSE', atsToken: 'acme' },
      { comeetEnabled: false },
    );
    assert.equal(out.candidates.length, 1);
    const norm = normalizeDiscoveryCandidate(out.candidates[0]!);
    assert.equal(norm.primaryLocation, 'Paris, France');
    assert.deepEqual(norm.countries, ['FR']);
    assert.ok(!norm.countries.includes('IL'));
  });

  it('Lever: combines descriptionPlain, lists[], and additional while keeping categories.location primary', async () => {
    globalThis.fetch = async () =>
      mockJsonResponse([
        {
          id: 'lev-123',
          text: 'Head of Product',
          categories: {
            location: 'Tel Aviv, Israel',
            allLocations: ['Tel Aviv, Israel', 'New York, NY'],
            department: 'Product Management',
            commitment: 'Full-Time',
          },
          workplaceType: 'hybrid',
          country: 'IL',
          descriptionPlain: 'Intro paragraph.',
          lists: [{ text: 'Responsibilities', content: '<li>Own roadmap</li>' }],
          additionalPlain: 'Equal opportunity employer.',
          hostedUrl: 'https://jobs.lever.co/acme/lev-123',
          createdAt: 1763500000000,
        },
      ]);

    const out = await leverDiscoveryAdapter.fetchCandidates(
      { companyId: 102, companyName: 'Acme', atsType: 'LEVER', atsToken: 'acme' },
      { comeetEnabled: false },
    );
    assert.equal(out.candidates.length, 1);
    const norm = normalizeDiscoveryCandidate(out.candidates[0]!);
    assert.deepEqual(norm.countries, ['IL']);
    assert.equal(norm.city, 'Tel Aviv');
    assert.equal(norm.workplace, 'HYBRID');
    assert.match(norm.descriptionText, /Intro paragraph/);
    assert.match(norm.descriptionText, /Own roadmap/);
    assert.match(norm.descriptionText, /Equal opportunity/);
  });

  it('Ashby: filters out isListed=false and keeps primary location separate from secondaryLocations', async () => {
    globalThis.fetch = async () =>
      mockJsonResponse({
        jobs: [
          {
            id: 'ash-listed',
            title: 'Group Product Manager',
            location: 'Herzliya, Israel',
            secondaryLocations: [{ location: 'London, UK' }],
            publishedAt: '2026-11-18T12:00:00Z',
            isListed: true,
            isRemote: false,
            workplaceType: 'Hybrid',
            jobUrl: 'https://jobs.ashbyhq.com/acme/ash-listed',
            descriptionHtml: '<p>Build enterprise SaaS.</p>',
          },
          {
            id: 'ash-unlisted',
            title: 'Hidden Role',
            location: 'Herzliya, Israel',
            publishedAt: '2026-11-18T12:00:00Z',
            isListed: false,
            jobUrl: 'https://jobs.ashbyhq.com/acme/ash-unlisted',
          },
        ],
      });

    const out = await ashbyDiscoveryAdapter.fetchCandidates(
      { companyId: 103, companyName: 'Acme', atsType: 'ASHBY', atsToken: 'acme' },
      { comeetEnabled: false },
    );
    assert.equal(out.candidates.length, 1);
    const norm = normalizeDiscoveryCandidate(out.candidates[0]!);
    assert.equal(norm.externalId, 'ash-listed');
    assert.deepEqual(norm.countries, ['IL']);
    assert.equal(norm.city, 'Herzliya');
  });

  it('SmartRecruiters: pre-filters on list metadata before fetching per-job details', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('/postings?')) {
        return mockJsonResponse({
          totalFound: 2,
          content: [
            {
              id: 'sr-match',
              name: 'VP Product',
              releasedDate: '2026-11-19T10:00:00Z',
              location: { city: 'Tel Aviv', country: 'il', hybrid: true },
            },
            {
              id: 'sr-skip',
              name: 'Office Manager',
              releasedDate: '2026-11-19T10:00:00Z',
              location: { city: 'Berlin', country: 'de' },
            },
          ],
        });
      }
      if (url.endsWith('/postings/sr-match')) {
        return mockJsonResponse({
          id: 'sr-match',
          postingUrl: 'https://jobs.smartrecruiters.com/Acme/sr-match',
          jobAd: {
            sections: {
              jobDescription: { text: '<p>Detailed VP Product description</p>' },
            },
          },
        });
      }
      throw new Error(`Unexpected detail fetch: ${url}`);
    };

    const out = await smartRecruitersDiscoveryAdapter.fetchCandidates(
      { companyId: 104, companyName: 'Acme', atsType: 'SMARTRECRUITERS', atsToken: 'Acme' },
      {
        comeetEnabled: false,
        shouldFetchDetail: (preview) =>
          preview.title.includes('Product') && preview.structuredCountries.includes('IL'),
      },
    );

    assert.equal(out.candidates.length, 2);
    assert.equal(requestedUrls.length, 2, 'only 1 list call + 1 matching detail call should be made');
    const matched = normalizeDiscoveryCandidate(out.candidates.find((c) => c.externalId === 'sr-match')!);
    assert.match(matched.descriptionText, /Detailed VP Product description/);
  });

  it('Recruitee: maps published offers and skips non-published drafts', async () => {
    globalThis.fetch = async () =>
      mockJsonResponse({
        offers: [
          {
            id: 777,
            title: 'Product Lead',
            slug: 'product-lead',
            status: 'published',
            location: 'Tel Aviv, Israel',
            city: 'Tel Aviv',
            country_code: 'IL',
            hybrid: true,
            published_at: '2026-11-10 09:30:00 UTC',
            description: '<p>Lead our product squad.</p>',
          },
          {
            id: 778,
            title: 'Draft Role',
            status: 'archived',
            location: 'Tel Aviv, Israel',
          },
        ],
      });

    const out = await recruiteeDiscoveryAdapter.fetchCandidates(
      { companyId: 105, companyName: 'Acme', atsType: 'RECRUITEE', atsToken: 'acme' },
      { comeetEnabled: false },
    );
    assert.equal(out.candidates.length, 1);
    const norm = normalizeDiscoveryCandidate(out.candidates[0]!);
    assert.equal(norm.externalId, '777');
    assert.deepEqual(norm.countries, ['IL']);
    assert.equal(norm.workplace, 'HYBRID');
  });

  it('classifies HTTP 429, 401/403, 500, 404, schema drift, and timeout errors accurately', () => {
    assert.equal(classifyFetchError(new HttpError('https://x', 429, 'Too Many Requests')), 'rate_limit');
    assert.equal(classifyFetchError(new HttpError('https://x', 401, 'Unauthorized')), 'auth');
    assert.equal(classifyFetchError(new HttpError('https://x', 403, 'Forbidden')), 'auth');
    assert.equal(classifyFetchError(new HttpError('https://x', 404, 'Not Found')), 'slug_gone');
    assert.equal(classifyFetchError(new HttpError('https://x', 503, 'Service Unavailable')), 'server');
    assert.equal(classifyFetchError(new Error('Greenhouse schema invalid for "x"')), 'bad_payload');
    assert.equal(classifyFetchError(new Error('GET https://x timed out after 12000ms')), 'network');
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    assert.equal(classifyFetchError(abortErr), 'network');
  });
});
