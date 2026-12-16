import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyRunStatus,
  discoverProfileLockKey,
  DiscoverRunGuardError,
  runDiscoveryBoardCoordinator,
  type DiscoverRunProgress,
} from './runner';
import { canonicalizeDiscoveryUrl, decideDiscoveryDedupe, type ExistingListingForDedupe } from './dedupe';
import type { JobSourceAdapter } from './adapter';
import type { DiscoveredJobCandidate } from './normalize';
import type { IngestCandidateEntry, IngestSourceBatchInput, IngestSourceBatchResult } from './store';

function createInMemoryIngestHarness() {
  let nextListingId = 1;
  const listings: ExistingListingForDedupe[] = [];
  const provenanceByListing = new Map<number, { companyId: number; provider: string; externalId: string }[]>();
  let inFlightIngest = 0;
  let maxInFlightIngest = 0;

  async function ingestBatch(input: IngestSourceBatchInput): Promise<IngestSourceBatchResult> {
    inFlightIngest++;
    maxInFlightIngest = Math.max(maxInFlightIngest, inFlightIngest);
    try {
      // Yield a microtask + short timer to expose any concurrency race if ingestLimit(1) were absent
      await new Promise((r) => setTimeout(r, 2));

      let jobsNew = 0;
      let jobsDeduped = 0;
      const listingIds: number[] = [];

      for (const entry of input.entries as IngestCandidateEntry[]) {
        const c = entry.candidate;
        const urlInfo = canonicalizeDiscoveryUrl(c.url);
        const decision = decideDiscoveryDedupe(c, urlInfo, listings);

        if (
          decision.action === 'update_existing_source' ||
          decision.action === 'merge_by_canonical_url' ||
          decision.action === 'merge_cross_source_composite'
        ) {
          const existing = listings.find((l) => l.id === decision.listingId)!;
          if (!existing.sources.some((s) => s.companyId === c.companyId && s.externalId === c.externalId)) {
            existing.sources = [
              ...existing.sources,
              {
                companyId: c.companyId,
                atsType: input.provider,
                externalId: c.externalId,
                url: c.url,
              },
            ];
            provenanceByListing.get(existing.id)!.push({
              companyId: c.companyId,
              provider: input.provider,
              externalId: c.externalId,
            });
            jobsDeduped++;
          }
          listingIds.push(existing.id);
        } else {
          const id = nextListingId++;
          listings.push({
            id,
            canonicalUrl: urlInfo.canonicalUrl,
            canonicalUrlKey: urlInfo.canonicalUrlKey,
            title: c.title,
            normalizedTitle: c.normalizedTitle,
            employerName: c.employerName,
            employerKey: c.employerKey,
            primaryLocation: c.primaryLocation,
            normalizedLocation: c.normalizedLocation,
            city: c.city,
            department: c.department,
            normalizedDepartment: c.normalizedDepartment,
            descriptionText: c.descriptionText,
            descriptionSimhash: c.descriptionSimhash,
            postedAt: c.postedAt,
            postedAtKnown: c.postedAtKnown,
            sources: [
              {
                companyId: c.companyId,
                atsType: input.provider,
                externalId: c.externalId,
                url: c.url,
              },
            ],
          });
          provenanceByListing.set(id, [
            { companyId: c.companyId, provider: input.provider, externalId: c.externalId },
          ]);
          jobsNew++;
          listingIds.push(id);
        }
      }

      return { jobsNew, jobsDeduped, listingIds };
    } finally {
      inFlightIngest--;
    }
  }

  return {
    ingestBatch,
    listings,
    provenanceByListing,
    getMaxInFlightIngest: () => maxInFlightIngest,
  };
}

function makeCandidate(overrides: Partial<DiscoveredJobCandidate> & { externalId: string; title: string; url: string }): DiscoveredJobCandidate {
  return {
    companyId: 1,
    companyName: 'Wix',
    atsType: 'GREENHOUSE',
    boardToken: 'wix',
    primaryLocation: 'Tel Aviv, Israel',
    rawLocation: 'Tel Aviv, Israel',
    secondaryLocations: [],
    department: 'Core Engineering',
    employmentType: 'Full-time',
    descriptionHtmlOrText: '<p>Build distributed backend services in TypeScript and PostgreSQL.</p>',
    postedAt: new Date('2026-11-30T10:00:00Z'),
    postedAtKnown: true,
    sourceUpdatedAt: new Date('2026-11-30T10:00:00Z'),
    applyUrl: overrides.url,
    ...overrides,
  };
}

describe('classifyRunStatus — BrokenRun & partial-failure threshold', () => {
  it('returns OK when 0 sources fail', () => {
    assert.equal(
      classifyRunStatus({ sourcesQueried: 10, sourcesSucceeded: 10, sourcesFailed: 0 }),
      'OK',
    );
    assert.equal(
      classifyRunStatus({ sourcesQueried: 0, sourcesSucceeded: 0, sourcesFailed: 0 }),
      'OK',
    );
  });

  it('returns PARTIAL when some sources fail within the 50% threshold', () => {
    assert.equal(
      classifyRunStatus({ sourcesQueried: 10, sourcesSucceeded: 8, sourcesFailed: 2 }),
      'PARTIAL',
    );
    assert.equal(
      classifyRunStatus({ sourcesQueried: 4, sourcesSucceeded: 2, sourcesFailed: 2 }),
      'PARTIAL',
    );
    assert.equal(
      classifyRunStatus({ sourcesQueried: 2, sourcesSucceeded: 1, sourcesFailed: 1 }),
      'PARTIAL',
    );
  });

  it('returns FAILED (BrokenRun) when all sources fail or > 50% fail on >= 4 sources', () => {
    assert.equal(
      classifyRunStatus({ sourcesQueried: 3, sourcesSucceeded: 0, sourcesFailed: 3 }),
      'FAILED',
    );
    assert.equal(
      classifyRunStatus({ sourcesQueried: 6, sourcesSucceeded: 2, sourcesFailed: 4 }),
      'FAILED',
    );
  });
});

describe('DiscoverRunGuardError & per-profile advisory lock key', () => {
  it('carries structured guard codes for unapproved titles, missing profiles, and run_in_progress', () => {
    const err = new DiscoverRunGuardError('Approve titles first', 'titles_not_approved');
    assert.equal(err.code, 'titles_not_approved');
    assert.equal(err.name, 'DiscoverRunGuardError');

    const lockErr = new DiscoverRunGuardError('Already running', 'run_in_progress');
    assert.equal(lockErr.code, 'run_in_progress');
  });

  it('derives distinct per-profile lock keys so unrelated profiles do not block each other', () => {
    assert.notEqual(discoverProfileLockKey(1), discoverProfileLockKey(2));
    assert.equal(discoverProfileLockKey(42), discoverProfileLockKey(42));
  });
});

describe('runDiscoveryBoardCoordinator — concurrent fetch + serialized ingestion regression', () => {
  const baseProfile = {
    id: 1,
    includedTitles: ['Senior Backend Engineer', 'Staff Backend Engineer'],
    excludedTerms: ['Junior', 'Intern'],
    countries: ['IL'],
    regions: [],
    cities: ['Tel Aviv'],
    workplace: [],
  };

  it('merges two concurrent ATS boards for the same employer deterministically across 20 runs without serializing network fetch', async () => {
    for (let iteration = 0; iteration < 20; iteration++) {
      const harness = createInMemoryIngestHarness();
      let inFlightFetch = 0;
      let maxInFlightFetch = 0;

      const ghDelayMs = iteration % 2 === 0 ? 1 : 6;
      const leverDelayMs = iteration % 2 === 0 ? 6 : 1;

      const ghAdapter: JobSourceAdapter = {
        provider: 'GREENHOUSE',
        supports: () => true,
        async fetchCandidates(target) {
          inFlightFetch++;
          maxInFlightFetch = Math.max(maxInFlightFetch, inFlightFetch);
          try {
            await new Promise((r) => setTimeout(r, ghDelayMs));
            return {
              provider: 'GREENHOUSE',
              boardToken: target.atsToken,
              listedInFull: true,
              rawFetchedCount: 1,
              candidates: [
                makeCandidate({
                  companyId: target.companyId,
                  companyName: target.companyName,
                  atsType: 'GREENHOUSE',
                  externalId: 'gh-1001',
                  title: 'Senior Backend Engineer',
                  url: 'https://boards.greenhouse.io/wix/jobs/1001',
                }),
              ],
            };
          } finally {
            inFlightFetch--;
          }
        },
      };

      const leverAdapter: JobSourceAdapter = {
        provider: 'LEVER',
        supports: () => true,
        async fetchCandidates(target) {
          inFlightFetch++;
          maxInFlightFetch = Math.max(maxInFlightFetch, inFlightFetch);
          try {
            await new Promise((r) => setTimeout(r, leverDelayMs));
            return {
              provider: 'LEVER',
              boardToken: target.atsToken,
              listedInFull: true,
              rawFetchedCount: 1,
              candidates: [
                makeCandidate({
                  companyId: target.companyId,
                  companyName: target.companyName,
                  atsType: 'LEVER',
                  externalId: 'lev-1001',
                  title: 'Senior Backend Engineer',
                  url: 'https://jobs.lever.co/wix/lev-1001',
                }),
              ],
            };
          } finally {
            inFlightFetch--;
          }
        },
      };

      const progress: DiscoverRunProgress = {
        runId: iteration + 1,
        profileId: 1,
        sourcesTotal: 2,
        sourcesDone: 0,
        sourcesSucceeded: 0,
        sourcesFailed: 0,
        jobsFetched: 0,
        jobsMatched: 0,
        jobsNew: 0,
        jobsDeduped: 0,
      };

      await runDiscoveryBoardCoordinator({
        profile: baseProfile,
        runId: iteration + 1,
        targets: [
          {
            target: { companyId: 10, companyName: 'Wix', atsType: 'GREENHOUSE', atsToken: 'wix' },
            adapter: ghAdapter,
          },
          {
            target: { companyId: 11, companyName: 'Wix', atsType: 'LEVER', atsToken: 'wix' },
            adapter: leverAdapter,
          },
        ],
        adapterCtx: { comeetEnabled: false },
        concurrency: 5,
        progress,
        errors: [],
        ingestBatch: harness.ingestBatch,
        recordSourceRun: async () => {},
        updateCompanyHealth: async () => {},
      });

      assert.equal(maxInFlightFetch, 2, `iteration ${iteration}: external fetches must run concurrently`);
      assert.equal(harness.getMaxInFlightIngest(), 1, `iteration ${iteration}: DB ingestion must be serialized`);
      assert.equal(harness.listings.length, 1, `iteration ${iteration}: expected 1 canonical DiscoverListing`);
      assert.equal(
        harness.provenanceByListing.get(harness.listings[0]!.id)!.length,
        2,
        `iteration ${iteration}: expected 2 DiscoverSourceListing provenance records`,
      );
      assert.equal(progress.jobsNew, 1);
      assert.equal(progress.jobsDeduped, 1);
      assert.equal(progress.sourcesSucceeded, 2);
      assert.equal(progress.sourcesFailed, 0);
    }
  });

  it('keeps two genuinely different requisitions from the same employer separate', async () => {
    const harness = createInMemoryIngestHarness();
    const ghAdapter: JobSourceAdapter = {
      provider: 'GREENHOUSE',
      supports: () => true,
      async fetchCandidates(target) {
        return {
          provider: 'GREENHOUSE',
          boardToken: target.atsToken,
          listedInFull: true,
          rawFetchedCount: 2,
          candidates: [
            makeCandidate({
              companyId: target.companyId,
              companyName: target.companyName,
              atsType: 'GREENHOUSE',
              externalId: 'gh-1001',
              title: 'Senior Backend Engineer',
              url: 'https://boards.greenhouse.io/wix/jobs/1001',
            }),
            makeCandidate({
              companyId: target.companyId,
              companyName: target.companyName,
              atsType: 'GREENHOUSE',
              externalId: 'gh-1002',
              title: 'Senior Backend Engineer',
              url: 'https://boards.greenhouse.io/wix/jobs/1002',
            }),
          ],
        };
      },
    };

    const progress: DiscoverRunProgress = {
      runId: 1,
      profileId: 1,
      sourcesTotal: 1,
      sourcesDone: 0,
      sourcesSucceeded: 0,
      sourcesFailed: 0,
      jobsFetched: 0,
      jobsMatched: 0,
      jobsNew: 0,
      jobsDeduped: 0,
    };

    await runDiscoveryBoardCoordinator({
      profile: baseProfile,
      runId: 1,
      targets: [
        {
          target: { companyId: 10, companyName: 'Wix', atsType: 'GREENHOUSE', atsToken: 'wix' },
          adapter: ghAdapter,
        },
      ],
      adapterCtx: { comeetEnabled: false },
      concurrency: 5,
      progress,
      errors: [],
      ingestBatch: harness.ingestBatch,
      recordSourceRun: async () => {},
      updateCompanyHealth: async () => {},
    });

    assert.equal(harness.listings.length, 2);
    assert.equal(progress.jobsNew, 2);
    assert.equal(progress.jobsDeduped, 0);
  });

  it('does not roll back a successfully ingested source when another source fails', async () => {
    const harness = createInMemoryIngestHarness();
    const okAdapter: JobSourceAdapter = {
      provider: 'GREENHOUSE',
      supports: () => true,
      async fetchCandidates(target) {
        return {
          provider: 'GREENHOUSE',
          boardToken: target.atsToken,
          listedInFull: true,
          rawFetchedCount: 1,
          candidates: [
            makeCandidate({
              companyId: target.companyId,
              companyName: target.companyName,
              atsType: 'GREENHOUSE',
              externalId: 'gh-2001',
              title: 'Staff Backend Engineer',
              url: 'https://boards.greenhouse.io/wix/jobs/2001',
            }),
          ],
        };
      },
    };
    const failAdapter: JobSourceAdapter = {
      provider: 'LEVER',
      supports: () => true,
      async fetchCandidates() {
        throw new Error('Upstream 503');
      },
    };

    const progress: DiscoverRunProgress = {
      runId: 1,
      profileId: 1,
      sourcesTotal: 2,
      sourcesDone: 0,
      sourcesSucceeded: 0,
      sourcesFailed: 0,
      jobsFetched: 0,
      jobsMatched: 0,
      jobsNew: 0,
      jobsDeduped: 0,
    };
    const errors: string[] = [];

    await runDiscoveryBoardCoordinator({
      profile: baseProfile,
      runId: 1,
      targets: [
        {
          target: { companyId: 10, companyName: 'Wix', atsType: 'GREENHOUSE', atsToken: 'wix' },
          adapter: okAdapter,
        },
        {
          target: { companyId: 11, companyName: 'Wix', atsType: 'LEVER', atsToken: 'wix' },
          adapter: failAdapter,
        },
      ],
      adapterCtx: { comeetEnabled: false },
      concurrency: 5,
      progress,
      errors,
      ingestBatch: harness.ingestBatch,
      recordSourceRun: async () => {},
      updateCompanyHealth: async () => {},
    });

    assert.equal(progress.sourcesSucceeded, 1);
    assert.equal(progress.sourcesFailed, 1);
    assert.equal(progress.jobsNew, 1);
    assert.equal(harness.listings.length, 1);
    assert.equal(errors.length, 1);
  });
});
