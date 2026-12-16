import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDiscoveryCandidate } from './normalize';

describe('normalizeDiscoveryCandidate', () => {
  it('normalizes title, employerKey, location, HTML description, and preserves provenance', () => {
    const posted = new Date('2026-10-15T09:00:00Z');
    const norm = normalizeDiscoveryCandidate({
      companyId: 10,
      companyName: 'Wiz, Inc.',
      atsType: 'GREENHOUSE',
      boardToken: 'wiz',
      externalId: 'gh-12345',
      title: '  VP, Product   Management ',
      primaryLocation: 'Tel Aviv, Israel (Hybrid)',
      secondaryLocations: ['New York, NY'],
      rawLocation: 'Tel Aviv, Israel (Hybrid); New York, NY',
      department: 'Product & Design',
      descriptionHtmlOrText: '<p>We are looking for a <b>VP Product</b>.<script>alert(1)</script></p>',
      url: 'https://boards.greenhouse.io/wiz/jobs/12345',
      postedAt: posted,
      postedAtKnown: true,
    });

    assert.equal(norm.title, 'VP, Product Management');
    assert.equal(norm.normalizedTitle, 'vp product management');
    assert.equal(norm.employerName, 'Wiz, Inc.');
    assert.equal(norm.employerKey, 'wiz');
    assert.deepEqual(norm.countries, ['IL']);
    assert.equal(norm.city, 'Tel Aviv');
    assert.equal(norm.workplace, 'HYBRID');
    assert.equal(norm.descriptionText, 'We are looking for a VP Product .');
    assert.ok(!norm.descriptionText.includes('<script>'));
    assert.equal(norm.postedAt?.toISOString(), posted.toISOString());
    assert.equal(norm.postedAtKnown, true);
    assert.equal(norm.provenance.postedAt, 'source_structured');
    assert.equal(norm.provenance.seniority, 'unknown');
    assert.equal(norm.seniority, null);
    assert.equal(norm.employmentType, null);
  });

  it('keeps postedAt null and postedAtKnown false when the source did not provide a date', () => {
    const norm = normalizeDiscoveryCandidate({
      companyId: 11,
      companyName: 'AppsFlyer',
      atsType: 'GREENHOUSE',
      boardToken: 'appsflyer',
      externalId: 'gh-999',
      title: 'Head of Product',
      primaryLocation: 'Herzliya, Israel',
      rawLocation: 'Herzliya, Israel',
      descriptionHtmlOrText: 'Head of Product description',
      url: 'https://boards.greenhouse.io/appsflyer/jobs/999',
      postedAt: new Date(),
      postedAtKnown: false,
    });

    assert.equal(norm.postedAt, null);
    assert.equal(norm.postedAtKnown, false);
    assert.equal(norm.provenance.postedAt, 'unknown');
  });
});
