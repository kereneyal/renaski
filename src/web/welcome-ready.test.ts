import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readyRows, type ReadyFacts, type ReadyRow, type ReadyRowKey } from './welcome-ready';

function byKeyOf(rows: ReadyRow[]): Record<ReadyRowKey, ReadyRow> {
  return Object.fromEntries(rows.map((r) => [r.key, r])) as Record<ReadyRowKey, ReadyRow>;
}

const set: ReadyFacts = {
  engine: 'Claude Code',
  profile: { name: 'Product', roles: ['product manager'], stack: [], ready: true },
  places: ['Israel'],
  workplace: ['On-site', 'Hybrid'],
  resumes: 2,
  achievements: 4,
  sourcesOn: 14,
  scored: 77,
  matches: 9,
  watchOn: true,
};

test('a finished setup has every row set, each with the page that changes it', () => {
  const rows = readyRows(set);
  assert.deepEqual(
    rows.map((r) => r.key),
    ['ai', 'profile', 'places', 'resumes', 'career', 'sources', 'matches', 'watch'],
  );
  assert.ok(rows.every((r) => r.ok));
  assert.ok(rows.every((r) => r.href.startsWith('/')), 'every link stays inside the dashboard');
  const byKey = byKeyOf(rows);
  assert.equal(byKey.ai.value, 'Claude Code');
  assert.equal(byKey.profile.value, 'Product: product manager');
  assert.equal(byKey.places.value, 'Israel, On-site, Hybrid');
  assert.equal(byKey.matches.value, 'Scored: 77 · Matching: 9');
  assert.equal(byKey.career.value, '4');
  assert.equal(byKey.career.href, '/career');
  assert.equal(byKey.watch.value, 'Running');
});

test('what is missing reads as not yet, never as set', () => {
  const rows = readyRows({
    ...set,
    engine: null,
    profile: null,
    places: [],
    workplace: [],
    resumes: 0,
    achievements: 0,
    sourcesOn: 0,
    scored: 0,
    matches: 0,
    watchOn: false,
  });
  assert.ok(rows.every((r) => !r.ok));
  const byKey = byKeyOf(rows);
  assert.equal(byKey.ai.value, 'None connected yet');
  assert.equal(byKey.profile.value, 'No search yet');
  assert.equal(byKey.places.value, 'Anywhere — no country chosen yet');
  assert.equal(byKey.resumes.value, 'None uploaded yet');
  assert.equal(byKey.career.value, 'None confirmed yet');
  assert.equal(byKey.watch.value, 'Paused');
});

test('a blank profile is not set up, and only arrangements is still "anywhere" for places', () => {
  const rows = readyRows({ ...set, profile: { name: 'Main', roles: [], stack: [], ready: false }, places: [] });
  const byKey = byKeyOf(rows);
  assert.equal(byKey.profile.ok, false);
  assert.equal(byKey.profile.value, 'Main');
  assert.equal(byKey.places.ok, false, 'no country chosen');
  assert.equal(byKey.places.value, 'On-site, Hybrid');
});

test('a long list stays one line', () => {
  const rows = readyRows({ ...set, profile: { name: 'Eng', roles: ['a', 'b', 'c'], stack: ['d', 'e', 'f'], ready: true } });
  assert.equal(rows.find((r) => r.key === 'profile')?.value, 'Eng: a, b, c, d +2');
});
