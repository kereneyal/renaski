import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractAtsToken } from '../text-utils';
import {
  RESOLVE_ORDER,
  boardUrl,
  buildPreview,
  allowedAttempt,
  catalogEntries,
  keyOf,
  type ResolvedEntry,
} from './resolve';

const target = {
  name: 'Rocket.Chat',
  segment: 'php-laravel',
  atsType: 'GREENHOUSE' as const,
  atsToken: 'rocketchat',
};

test('the resolve chain covers all twelve per-company vendors, in order', () => {
  assert.deepEqual(RESOLVE_ORDER, [
    'GREENHOUSE',
    'ASHBY',
    'LEVER',
    'WORKABLE',
    'SMARTRECRUITERS',
    'RECRUITEE',
    'BREEZY',
    'BAMBOOHR',
    'PINPOINT',
    'RIPPLING',
      'PERSONIO',
      'TEAMTAILOR',
  ]);
});

test('allowedAttempt accepts only the catalog\'s own pair, never a guessed slug', () => {
  assert.deepEqual(allowedAttempt(target, 'GREENHOUSE', 'rocketchat'), { atsType: 'GREENHOUSE', atsToken: 'rocketchat' });
  assert.equal(allowedAttempt(target, 'LEVER', 'rocketchat'), null);
  assert.equal(allowedAttempt(target, 'GREENHOUSE', 'someone-else'), null);
  assert.equal(allowedAttempt(target, 'MANUAL', 'rocketchat'), null);
});

test('catalogEntries previews a pack of any size with its board links and no request', () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({ ...target, name: `Co ${i}`, atsToken: `co${i}` }));
  const entries = catalogEntries(many);
  assert.equal(entries.length, 5000);
  assert.equal(entries[42]?.boardUrl, 'https://job-boards.greenhouse.io/co42');
});

test('boardUrl round-trips through extractAtsToken for every vendor', () => {
  for (const atsType of RESOLVE_ORDER) {
    const parsed = extractAtsToken(boardUrl(atsType, 'acme'));
    assert.deepEqual(
      parsed,
      { atsType, atsToken: 'acme' },
      `${atsType} board URL did not round-trip`,
    );
  }
});

const resolved = (
  name: string,
  atsType: ResolvedEntry['atsType'],
  atsToken: string,
): ResolvedEntry => ({
  name,
  segment: 'seg',
  atsType,
  atsToken,
  boardUrl: boardUrl(atsType, atsToken),
});

test('buildPreview separates new boards from ones already tracked', () => {
  const preview = buildPreview(
    [resolved('Vercel', 'GREENHOUSE', 'vercel'), resolved('Linear', 'ASHBY', 'linear')],
    new Set(['ASHBY:linear']),
  );

  assert.deepEqual(preview.toAdd.map((e) => e.name), ['Vercel']);
  assert.deepEqual(preview.alreadyAdded.map((e) => e.name), ['Linear']);
});

test('buildPreview is idempotent — a re-import adds nothing', () => {
  const entries = [
    resolved('Vercel', 'GREENHOUSE', 'vercel'),
    resolved('Linear', 'ASHBY', 'linear'),
  ];
  const first = buildPreview(entries, new Set());
  const afterImport = new Set(
    first.toAdd.map((e) => keyOf(e.atsType, e.atsToken)),
  );

  const second = buildPreview(entries, afterImport);
  assert.equal(second.toAdd.length, 0);
  assert.equal(second.alreadyAdded.length, 2);
});

test('buildPreview collapses two names that resolve to the same board', () => {
  const preview = buildPreview(
    [resolved('Kit', 'ASHBY', 'kit'), resolved('ConvertKit', 'ASHBY', 'kit')],
    new Set(),
  );
  assert.equal(preview.toAdd.length, 1);
  assert.equal(preview.alreadyAdded.length, 1);
});
