import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeDiscoveryUrl,
  decideDiscoveryDedupe,
  selectEarliestPostedAt,
  selectPreferredCanonicalUrl,
  type ExistingListingForDedupe,
} from './dedupe';
import { normalizeDiscoveryCandidate } from './normalize';

function makeCandidate(overrides: Partial<Parameters<typeof normalizeDiscoveryCandidate>[0]> = {}) {
  return normalizeDiscoveryCandidate({
    companyId: 1,
    companyName: 'Wiz',
    atsType: 'GREENHOUSE',
    boardToken: 'wiz',
    externalId: '1001',
    title: 'VP Product',
    primaryLocation: 'Tel Aviv, Israel',
    rawLocation: 'Tel Aviv, Israel',
    department: 'Product',
    descriptionHtmlOrText:
      'We are hiring a VP Product in Tel Aviv to lead our cloud security platform strategy, enterprise roadmap, and product management group across three product lines.',
    url: 'https://boards.greenhouse.io/wiz/jobs/1001001',
    postedAt: new Date('2026-10-10T10:00:00Z'),
    postedAtKnown: true,
    ...overrides,
  });
}

function toExisting(id: number, cand: ReturnType<typeof makeCandidate>): ExistingListingForDedupe {
  const urlInfo = canonicalizeDiscoveryUrl(cand.url);
  return {
    id,
    canonicalUrl: urlInfo.canonicalUrl,
    canonicalUrlKey: urlInfo.canonicalUrlKey,
    title: cand.title,
    normalizedTitle: cand.normalizedTitle,
    employerName: cand.employerName,
    employerKey: cand.employerKey,
    primaryLocation: cand.primaryLocation,
    normalizedLocation: cand.normalizedLocation,
    city: cand.city,
    department: cand.department,
    normalizedDepartment: cand.normalizedDepartment,
    descriptionText: cand.descriptionText,
    descriptionSimhash: cand.descriptionSimhash,
    postedAt: cand.postedAt,
    postedAtKnown: cand.postedAtKnown,
    sources: [
      {
        companyId: cand.companyId,
        atsType: cand.atsType,
        externalId: cand.externalId,
        url: cand.url,
      },
    ],
  };
}

describe('canonicalizeDiscoveryUrl', () => {
  it('strips tracking parameters while keeping functional parameters like gh_jid', () => {
    const a = canonicalizeDiscoveryUrl('https://www.wiz.io/careers/job?gh_jid=4455667&utm_source=linkedin&gh_src=abc#apply');
    const b = canonicalizeDiscoveryUrl('https://boards.greenhouse.io/wiz/jobs/4455667?fbclid=xyz');
    assert.equal(a.canonicalUrlKey, 'greenhouse:4455667');
    assert.equal(b.canonicalUrlKey, 'greenhouse:4455667');
    assert.ok(a.canonicalUrl.includes('gh_jid=4455667'));
    assert.ok(!a.canonicalUrl.includes('utm_source'));
  });
});

describe('decideDiscoveryDedupe — 4-stage deterministic deduplication', () => {
  it('Stage 1: matches exact (companyId, externalId) on the same source board', () => {
    const existing = toExisting(42, makeCandidate());
    const incoming = makeCandidate({ title: 'VP Product (Updated)' });
    const decision = decideDiscoveryDedupe(incoming, canonicalizeDiscoveryUrl(incoming.url), [existing]);
    assert.deepEqual(decision, { stage: 1, action: 'update_existing_source', listingId: 42 });
  });

  it('Stage 2: merges two sources pointing to the same canonical URL key', () => {
    const existing = toExisting(42, makeCandidate({ companyId: 1, externalId: 'gh-1001001', url: 'https://boards.greenhouse.io/wiz/jobs/1001001' }));
    const incoming = makeCandidate({
      companyId: 99,
      atsType: 'FEED',
      externalId: 'feed-item-7',
      url: 'https://www.wiz.io/careers?gh_jid=1001001&utm_source=rss',
    });
    const decision = decideDiscoveryDedupe(incoming, canonicalizeDiscoveryUrl(incoming.url), [existing]);
    assert.deepEqual(decision, { stage: 2, action: 'merge_by_canonical_url', listingId: 42 });
  });

  it('Stage 3: merges cross-source listings with identical (employerKey, normalizedTitle, normalizedLocation)', () => {
    const existing = toExisting(42, makeCandidate({ companyId: 1, atsType: 'GREENHOUSE', externalId: 'gh-1', url: 'https://boards.greenhouse.io/wiz/jobs/111111' }));
    const incoming = makeCandidate({
      companyId: 2,
      atsType: 'LEVER',
      externalId: 'lv-2',
      url: 'https://jobs.lever.co/wiz/222222',
    });
    const decision = decideDiscoveryDedupe(incoming, canonicalizeDiscoveryUrl(incoming.url), [existing]);
    assert.deepEqual(decision, { stage: 3, action: 'merge_cross_source_composite', listingId: 42 });
  });

  it('Stage 3 safety: NEVER merges two distinct externalIds from the SAME source board even if title and location match', () => {
    const existing = toExisting(42, makeCandidate({ companyId: 1, externalId: 'req-101', url: 'https://boards.greenhouse.io/wiz/jobs/101101' }));
    const incoming = makeCandidate({
      companyId: 1,
      externalId: 'req-102',
      url: 'https://boards.greenhouse.io/wiz/jobs/102102',
      descriptionHtmlOrText: 'Completely different team requisition for a second VP Product opening.',
    });
    const decision = decideDiscoveryDedupe(incoming, canonicalizeDiscoveryUrl(incoming.url), [existing]);
    assert.deepEqual(decision, { stage: 0, action: 'create_new', candidateDupOfId: null });
  });

  it('Stage 4: flags possible duplicate without auto-merging when locations differ across sources', () => {
    const existing = toExisting(42, makeCandidate({ companyId: 1, primaryLocation: 'Tel Aviv, Israel', rawLocation: 'Tel Aviv, Israel', url: 'https://boards.greenhouse.io/wiz/jobs/111111' }));
    const incoming = makeCandidate({
      companyId: 2,
      atsType: 'ASHBY',
      externalId: 'ash-9',
      primaryLocation: 'Herzliya, Israel',
      rawLocation: 'Herzliya, Israel',
      url: 'https://jobs.ashbyhq.com/wiz/999',
    });
    const decision = decideDiscoveryDedupe(incoming, canonicalizeDiscoveryUrl(incoming.url), [existing]);
    assert.deepEqual(decision, { stage: 4, action: 'flag_possible_duplicate', candidateDupOfId: 42 });
  });
});

describe('selectPreferredCanonicalUrl & selectEarliestPostedAt', () => {
  it('prefers direct vendor ATS URL over aggregator feed URL', () => {
    const res = selectPreferredCanonicalUrl(
      { url: 'https://remotive.com/remote-jobs/product/vp-product-123', atsType: 'REMOTIVE' },
      { url: 'https://boards.greenhouse.io/wiz/jobs/987654?utm_source=remotive', atsType: 'GREENHOUSE' },
    );
    assert.equal(res.canonicalUrl, 'https://boards.greenhouse.io/wiz/jobs/987654');
  });

  it('keeps the earliest known postedAt date', () => {
    const earlier = new Date('2026-10-01T00:00:00Z');
    const later = new Date('2026-10-05T00:00:00Z');
    const picked = selectEarliestPostedAt(
      { postedAt: later, postedAtKnown: true },
      { postedAt: earlier, postedAtKnown: true },
    );
    assert.equal(picked.postedAt?.toISOString(), earlier.toISOString());
    assert.equal(picked.postedAtKnown, true);
  });

  it('Stage 3: deduplicates an incoming ASHBY:monday.com candidate onto a historical GREENHOUSE:mondaydotcom listing', () => {
    const existingGh = toExisting(
      101,
      makeCandidate({
        companyId: 10,
        companyName: 'monday.com',
        atsType: 'GREENHOUSE',
        boardToken: 'mondaydotcom',
        externalId: '6543210',
        title: 'Growth Product Manager',
        primaryLocation: 'Tel Aviv',
        rawLocation: 'Tel Aviv',
        url: 'https://boards.greenhouse.io/mondaydotcom/jobs/6543210',
      }),
    );
    const incomingAshby = makeCandidate({
      companyId: 11,
      companyName: 'monday.com',
      atsType: 'ASHBY',
      boardToken: 'monday.com',
      externalId: '99f55839-e6b8-41e4-8c86-0f3e1082c256',
      title: 'Growth Product Manager',
      primaryLocation: 'Tel Aviv',
      rawLocation: 'Tel Aviv',
      url: 'https://jobs.ashbyhq.com/monday.com/99f55839-e6b8-41e4-8c86-0f3e1082c256',
    });
    const decision = decideDiscoveryDedupe(
      incomingAshby,
      canonicalizeDiscoveryUrl(incomingAshby.url),
      [existingGh],
    );
    assert.deepEqual(decision, { stage: 3, action: 'merge_cross_source_composite', listingId: 101 });
  });
});
