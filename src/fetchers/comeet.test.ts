import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comeetJob, comeetSkipped, isComeetRow } from './comeet';
import { mapComeetPositionToCandidate } from '../discover/comeet';

const TOKEN = 'B3.006::3B6128EB2219FA019FA19FAB222166B22';

test('a Comeet board stored as a careers page is recognised, a real careers page is not', () => {
  assert.equal(isComeetRow({ atsType: 'CAREER_PAGE', atsToken: TOKEN }), true);
  assert.equal(isComeetRow({ atsType: 'CAREER_PAGE', atsToken: 'https://example.com/careers' }), false);
  assert.equal(isComeetRow({ atsType: 'GREENHOUSE', atsToken: TOKEN }), false);
  assert.equal(isComeetRow({ atsType: 'CAREER_PAGE', atsToken: null }), false);
});

test('the walk skips a Comeet board only while Comeet is off; a working one is read', () => {
  const row = { atsType: 'CAREER_PAGE', atsToken: TOKEN };
  assert.equal(comeetSkipped(row, { comeet: false }), true);
  assert.equal(comeetSkipped(row, {}), true);
  assert.equal(comeetSkipped(row, { comeet: true }), false);
  assert.equal(comeetSkipped({ atsType: 'CAREER_PAGE', atsToken: 'https://example.com/careers' }, { comeet: false }), false);
});

test('a Comeet position becomes a stored job with its place, arrangement and date', () => {
  const c = mapComeetPositionToCandidate(
    {
      uid: 'A1.B2',
      name: 'Director of Product',
      location: { name: 'Tel Aviv', city: 'Tel Aviv', country: 'IL', is_remote: false },
      workplace_type: 'Hybrid',
      url_active_page: 'https://corporate.365scores.com/careers/?id=A1.B2',
      url_comeet_hosted_page: 'https://www.comeet.com/jobs/365scores/B3.006/director-of-product/A1.B2',
      time_updated: '2026-12-20T10:00:00Z',
      details: [{ name: 'Description', value: '<p>Lead the product.</p>', order: 1 }],
    },
    { companyId: 418, companyName: '365scores', boardToken: TOKEN },
  );
  assert.ok(c);
  const job = comeetJob(c, new Date('2026-12-27T08:00:00Z'));
  assert.equal(job.companyId, 418);
  assert.equal(job.externalId, 'comeet:A1.B2');
  assert.equal(job.title, 'Director of Product');
  assert.equal(job.url, 'https://corporate.365scores.com/careers/?id=A1.B2');
  assert.equal(job.postedAt.toISOString(), '2026-12-20T10:00:00.000Z');
  assert.equal(job.undated, undefined);
  assert.deepEqual(job.locationHints?.countries, ['IL']);
  assert.match(job.description, /Lead the product/);
});

test('a position with no date takes the read time and says it is undated', () => {
  const c = mapComeetPositionToCandidate(
    { uid: 'X', name: 'Head of Product', location: null, url_active_page: 'https://x.example/jobs/X' },
    { companyId: 1, companyName: 'X', boardToken: TOKEN },
  );
  assert.ok(c);
  const at = new Date('2026-12-27T08:00:00Z');
  const job = comeetJob(c, at);
  assert.equal(job.postedAt.getTime(), at.getTime());
  assert.equal(job.undated, true);
});
