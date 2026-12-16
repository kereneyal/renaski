import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checksumFor, compareManifests, identical } from './verify';
import type { ManifestEntry } from './scan';

const e = (path: string, sha256: string, size = 1, kind: ManifestEntry['kind'] = 'text'): ManifestEntry => ({ path, sha256, size, kind });

test('verify: the same listing is identical, under a prefix too', () => {
  const list = [e('Renaski.app/a', '1'), e('Renaski.app/b', '2'), e('Applications', '3', 0, 'link')];
  assert.ok(identical(compareManifests(list, [...list].reverse())));
  assert.ok(identical(compareManifests(list, list.slice(0, 2), 'Renaski.app/')));
});

test('verify: a changed, a missing and an extra file are each named', () => {
  const want = [e('x/a', '1'), e('x/b', '2'), e('x/c', '3')];
  const have = [e('x/a', '1'), e('x/b', '9'), e('x/d', '4')];
  assert.deepEqual(compareManifests(want, have, 'x/'), { missing: ['c'], extra: ['d'], changed: ['b'] });
});

test('verify: a size or a kind that moved is a change even when the hash did not', () => {
  assert.deepEqual(compareManifests([e('a', '1', 1)], [e('a', '1', 2)]).changed, ['a']);
  assert.deepEqual(compareManifests([e('a', '1', 1, 'text')], [e('a', '1', 1, 'binary')]).changed, ['a']);
});

test('verify: a checksum line is read whole, for the exact name only', () => {
  const sum = 'a'.repeat(64);
  const text = `${sum}  Renaski-1-arm64-local.dmg\nnot a line\n${'b'.repeat(63)}  short.dmg\n`;
  assert.equal(checksumFor(text, 'Renaski-1-arm64-local.dmg'), sum);
  assert.equal(checksumFor(text, 'short.dmg'), null);
  assert.equal(checksumFor(text, 'other.dmg'), null);
});
