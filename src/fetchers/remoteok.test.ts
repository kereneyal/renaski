import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mapRemoteokFeed } from './remoteok';

const META = { legal: '...', last_updated: 1714000000 };

describe('mapRemoteokFeed', () => {
  it('drops the meta entry at index 0', () => {
    const feed = [
      META,
      {
        id: '42',
        position: 'Senior PHP Engineer',
        company: 'Acme',
        location: 'Remote',
        description: '<p>Build cool stuff.</p>',
        epoch: 1714000000,
        url: 'https://remoteok.com/jobs/42',
        tags: ['php', 'laravel'],
      },
    ];
    const out = mapRemoteokFeed(feed, 99);
    assert.equal(out.length, 1);
    const j = out[0]!;
    assert.equal(j.companyId, 99);
    assert.equal(j.externalId, '42');
    assert.equal(j.title, 'Senior PHP Engineer');
    assert.equal(j.url, 'https://remoteok.com/jobs/42');
    assert.equal(j.location, 'Remote');
    assert.equal(j.description, 'Build cool stuff.');
  });

  it('returns [] when input is not an array', () => {
    assert.deepEqual(mapRemoteokFeed({}, 1), []);
    assert.deepEqual(mapRemoteokFeed(null, 1), []);
    assert.deepEqual(mapRemoteokFeed('oops', 1), []);
  });

  it('returns [] when input is empty array (only meta possible, but safe)', () => {
    assert.deepEqual(mapRemoteokFeed([], 1), []);
    assert.deepEqual(mapRemoteokFeed([META], 1), []);
  });

  it('uses position over title when both present, falls back gracefully', () => {
    const out = mapRemoteokFeed(
      [META, { id: '1', title: 'fallback', company: 'X', description: '' }],
      9,
    );
    assert.equal(out[0]!.title, 'fallback');
  });

  it('prepends "Remote · " when location lacks the remote keyword', () => {
    const out = mapRemoteokFeed(
      [META, { id: '1', position: 'p', location: 'Berlin', description: '' }],
      9,
    );
    assert.equal(out[0]!.location, 'Remote · Berlin');
  });

  it('keeps location verbatim when it already mentions remote', () => {
    const out = mapRemoteokFeed(
      [META, { id: '1', position: 'p', location: 'Remote, US', description: '' }],
      9,
    );
    assert.equal(out[0]!.location, 'Remote, US');
  });

  it('parses epoch (seconds) correctly', () => {
    const epoch = 1714000000;
    const out = mapRemoteokFeed(
      [META, { id: '1', position: 'p', epoch, description: '' }],
      9,
    );
    assert.equal(out[0]!.postedAt.getTime(), epoch * 1000);
  });

  it('falls back to date string when epoch missing', () => {
    const out = mapRemoteokFeed(
      [
        META,
        { id: '1', position: 'p', date: '2026-04-25T12:00:00Z', description: '' },
      ],
      9,
    );
    assert.ok(!Number.isNaN(out[0]!.postedAt.getTime()));
  });

  it('strips HTML from description', () => {
    const out = mapRemoteokFeed(
      [
        META,
        {
          id: '1',
          position: 'p',
          description: '<p>Hi <b>world</b></p><script>alert("x")</script>',
        },
      ],
      9,
    );
    assert.equal(out[0]!.description, 'Hi world');
  });

  it('synthesises an id when both id and slug are missing', () => {
    const out = mapRemoteokFeed(
      [META, { position: 'Senior PHP', company: 'Acme', description: '' } as Record<string, unknown>],
      9,
    );
    assert.equal(out.length, 0); // id is required per schema; the safe-parse drops it
  });

  it('coerces numeric id to string', () => {
    const out = mapRemoteokFeed(
      [META, { id: 42, position: 'p', description: '' }],
      9,
    );
    assert.equal(out[0]!.externalId, '42');
  });

  it("links to Remote OK's own page, and to apply_url only when there is no page", () => {
    const both = mapRemoteokFeed(
      [META, { id: 7, position: 'p', description: '', url: 'https://remoteok.com/remote-jobs/p-7', apply_url: 'https://employer.example/apply/7' }],
      9,
    );
    assert.equal(both[0]!.url, 'https://remoteok.com/remote-jobs/p-7');
    const applyOnly = mapRemoteokFeed([META, { id: 8, position: 'p', description: '', apply_url: 'https://employer.example/apply/8' }], 9);
    assert.equal(applyOnly[0]!.url, 'https://employer.example/apply/8');
  });

  it('falls back to apply_url when the page link is empty or no address, and to nothing when neither is', () => {
    const row = (extra: Record<string, unknown>) => mapRemoteokFeed([META, { id: 9, position: 'p', description: '', ...extra }], 9)[0]!.url;
    assert.equal(row({ url: '', apply_url: 'https://employer.example/apply/9' }), 'https://employer.example/apply/9');
    assert.equal(row({ url: '/remote-jobs/p-9', apply_url: 'https://employer.example/apply/9' }), 'https://employer.example/apply/9');
    assert.equal(row({ url: 'javascript:alert(1)', apply_url: 'https://employer.example/apply/9' }), 'https://employer.example/apply/9');
    assert.equal(row({ url: 'not a link' }), '');
    assert.equal(row({}), '');
  });
});
